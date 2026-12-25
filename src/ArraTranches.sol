// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC1155Holder} from "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ArraBonds} from "./ArraBonds.sol";
import {ArraEventOracle} from "./ArraEventOracle.sol";

/// @notice Transferable claim on one tranche of one portfolio (6 decimals, 1 token = 1 USDC paid in).
contract TrancheToken is ERC20 {
    address public immutable pool;

    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {
        pool = msg.sender;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        require(msg.sender == pool);
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external {
        require(msg.sender == pool);
        _burn(from, amount);
    }
}

/// @title Arra tranched portfolio
/// @notice Pools many event bonds and splits the result in two. One bond is all-or-nothing; dozens of
///         unrelated ones are not. Junior absorbs losses first and keeps the upside; senior is paid
///         first, up to its principal plus a fixed coupon.
///         Subscription -> Investing -> Winding down -> Closed (waterfall fixed, tokens redeemable).
/// @dev    The manager can only bid on Arra auctions, inside limits fixed at deployment: a cap per
///         series, a cap per risk group (events that can fail together), a minimum rate, and a latest
///         resolution date. It can never withdraw. The event oracle's `voidStale` guarantees every
///         position resolves, so the portfolio can always be closed.
contract ArraTranches is ERC1155Holder, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Limits {
        uint16 minJuniorBps; // junior share of the pool can never be below this
        uint16 seniorCouponBps; // senior's fixed return for the whole term
        uint16 maxSeriesBps; // most of the pool in one series
        uint16 maxGroupBps; // most of the pool in one risk group
        uint16 minRateBps; // no bids below this rate
        uint64 subscriptionEnd;
        uint64 investEnd; // no new bids after this
        uint64 maturity; // every event held must be resolvable by then
    }

    uint256 public constant BPS = 10_000;

    IERC20 public immutable usdc;
    ArraBonds public immutable bonds;
    address public immutable manager;
    TrancheToken public immutable senior;
    TrancheToken public immutable junior;
    Limits internal _limits;

    uint256 public seniorPrincipal;
    uint256 public juniorPrincipal;

    uint256[] internal _positions; // every series ever bid on
    mapping(uint256 seriesId => uint256[]) internal _bidIds; // our bids not yet turned into notes
    mapping(uint256 seriesId => uint256) public exposure; // USDC at risk in a series
    mapping(bytes32 riskGroup => uint256) public groupExposure;
    mapping(uint256 seriesId => bool) public isOpen; // bid on and not yet collected
    uint256 public openPositions;

    bool public closed;
    uint256 public seniorPot; // USDC left for senior holders after close
    uint256 public juniorPot;

    event Subscribed(address indexed investor, bool isSenior, uint256 amount);
    event PortfolioBid(uint256 indexed seriesId, uint256 bidId, uint256 amount, uint16 rateBps);
    event PositionSynced(uint256 indexed seriesId, uint256 notes);
    event PositionCollected(uint256 indexed seriesId, uint256 received);
    event Closed(uint256 total, uint256 toSenior, uint256 toJunior);
    event TrancheRedeemed(address indexed investor, bool isSenior, uint256 tokens, uint256 payout);

    error BadLimits();
    error NotManager();
    error WrongPhase();
    error NotEnoughJunior();
    error OverSeriesCap();
    error OverGroupCap();
    error RateTooLow();
    error ResolvesTooLate();
    error StillPending();
    error PositionsOpen();
    error ZeroAmount();

    constructor(string memory name, ArraBonds bonds_, address manager_, Limits memory l) {
        if (l.minJuniorBps == 0 || l.minJuniorBps > BPS || l.maxSeriesBps == 0 || l.maxGroupBps < l.maxSeriesBps || l.maxGroupBps > BPS) revert BadLimits();
        if (l.subscriptionEnd <= block.timestamp || l.investEnd <= l.subscriptionEnd || l.maturity < l.investEnd) revert BadLimits();
        bonds = bonds_;
        usdc = bonds_.usdc();
        manager = manager_;
        _limits = l;
        senior = new TrancheToken(string.concat(name, " Senior"), "arSR");
        junior = new TrancheToken(string.concat(name, " Junior"), "arJR");
        usdc.forceApprove(address(bonds_), type(uint256).max);
    }

    // ------------------------------------------------------------------ investors

    function subscribe(bool isSenior, uint256 amount) external nonReentrant {
        if (block.timestamp >= _limits.subscriptionEnd) revert WrongPhase();
        if (amount == 0) revert ZeroAmount();
        if (isSenior) {
            seniorPrincipal += amount;
            // junior / (junior + senior) >= minJuniorBps
            if (juniorPrincipal * BPS < (juniorPrincipal + seniorPrincipal) * _limits.minJuniorBps) revert NotEnoughJunior();
            senior.mint(msg.sender, amount);
        } else {
            juniorPrincipal += amount;
            junior.mint(msg.sender, amount);
        }
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit Subscribed(msg.sender, isSenior, amount);
    }

    /// @notice Burn tranche tokens for a pro-rata share of that tranche's pot once the pool is closed.
    function redeem(bool isSenior, uint256 tokens) external nonReentrant returns (uint256 payout) {
        if (!closed) revert WrongPhase();
        if (tokens == 0) revert ZeroAmount();
        TrancheToken t = isSenior ? senior : junior;
        uint256 pot = isSenior ? seniorPot : juniorPot;
        payout = Math.mulDiv(pot, tokens, t.totalSupply());
        if (isSenior) seniorPot = pot - payout;
        else juniorPot = pot - payout;
        t.burn(msg.sender, tokens);
        emit TrancheRedeemed(msg.sender, isSenior, tokens, payout);
        if (payout > 0) usdc.safeTransfer(msg.sender, payout);
    }

    // ------------------------------------------------------------------ manager

    function bid(uint256 seriesId, uint256 amount, uint16 rateBps) external nonReentrant returns (uint256 bidId) {
        if (msg.sender != manager) revert NotManager();
        Limits memory l = _limits;
        if (block.timestamp < l.subscriptionEnd || block.timestamp >= l.investEnd) revert WrongPhase();
        if (rateBps < l.minRateBps) revert RateTooLow();
        ArraBonds.Series memory s = bonds.getSeries(seriesId);
        if (bonds.oracle().termsOf(s.eventId).resolveBy > l.maturity) revert ResolvesTooLate();

        uint256 pool = seniorPrincipal + juniorPrincipal;
        uint256 e = exposure[seriesId] += amount;
        uint256 g = groupExposure[s.riskGroup] += amount;
        if (e * BPS > pool * l.maxSeriesBps) revert OverSeriesCap();
        if (g * BPS > pool * l.maxGroupBps) revert OverGroupCap();

        if (!isOpen[seriesId]) {
            isOpen[seriesId] = true;
            openPositions++;
            _positions.push(seriesId);
        }
        bidId = bonds.placeBid(seriesId, amount, rateBps);
        _bidIds[seriesId].push(bidId);
        emit PortfolioBid(seriesId, bidId, amount, rateBps);
    }

    // ------------------------------------------------------------------ anyone

    /// @notice After an auction clears, turn our bids into notes and free the exposure that was not filled.
    function sync(uint256 seriesId) public nonReentrant {
        _sync(seriesId);
    }

    /// @notice Collect a finished position: redeem settled notes, or take refunds from a failed auction.
    function collect(uint256 seriesId) external nonReentrant {
        if (!isOpen[seriesId]) revert WrongPhase();
        uint256 before = usdc.balanceOf(address(this));
        _sync(seriesId);
        ArraBonds.Series memory s = bonds.getSeries(seriesId);
        if (s.status == ArraBonds.SeriesStatus.Active) {
            bonds.settleSeries(seriesId); // reverts while the outcome is pending
        }
        uint256 notes = bonds.balanceOf(address(this), seriesId);
        if (notes > 0) bonds.redeem(seriesId, notes, address(this));
        groupExposure[s.riskGroup] -= exposure[seriesId];
        exposure[seriesId] = 0;
        isOpen[seriesId] = false;
        openPositions--;
        emit PositionCollected(seriesId, usdc.balanceOf(address(this)) - before);
    }

    /// @notice Fix the waterfall once nothing is left at risk: senior first, junior takes the rest.
    function close() external {
        if (closed || block.timestamp < _limits.investEnd) revert WrongPhase();
        if (openPositions != 0) revert PositionsOpen();
        closed = true;
        uint256 total = usdc.balanceOf(address(this));
        uint256 due = juniorPrincipal == 0 ? total : seniorDue();
        if (seniorPrincipal == 0) due = 0;
        seniorPot = Math.min(total, due);
        juniorPot = total - seniorPot;
        emit Closed(total, seniorPot, juniorPot);
    }

    // ------------------------------------------------------------------ views

    function limits() external view returns (Limits memory) {
        return _limits;
    }

    function positions() external view returns (uint256[] memory) {
        return _positions;
    }

    /// @notice Senior principal plus its fixed coupon: the most senior can ever receive.
    function seniorDue() public view returns (uint256) {
        return seniorPrincipal + (seniorPrincipal * _limits.seniorCouponBps) / BPS;
    }

    // ------------------------------------------------------------------ internals

    function _sync(uint256 seriesId) internal {
        ArraBonds.Series memory s = bonds.getSeries(seriesId);
        if (s.status == ArraBonds.SeriesStatus.Auction) {
            bonds.closeAuction(seriesId); // reverts while bidding is still open
            s = bonds.getSeries(seriesId);
        }
        uint256[] storage ids = _bidIds[seriesId];
        while (ids.length > 0) {
            uint256 id = ids[ids.length - 1];
            ids.pop();
            // settleBid is permissionless, so someone may have settled ours already.
            if (!bonds.getBid(seriesId, id).settled) bonds.settleBid(seriesId, id);
        }
        uint256 notes = bonds.balanceOf(address(this), seriesId);
        if (isOpen[seriesId] && notes < exposure[seriesId]) {
            groupExposure[s.riskGroup] -= exposure[seriesId] - notes;
            exposure[seriesId] = notes;
        }
        emit PositionSynced(seriesId, notes);
    }
}
