// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ArraEventOracle} from "./ArraEventOracle.sol";

/// @title Arra event-linked bonds
/// @notice A sponsor that would owe money if an event happens sells that risk to investors, the way
///         catastrophe bonds do for hurricanes:
///         - The sponsor escrows the most it is willing to pay, and asks for `principal` of protection.
///         - Investors bid (amount, rate) with the full amount in USDC. A uniform-price auction finds
///           the lowest rate that fills the issue; every filled investor earns that one rate.
///         - Event does not happen: notes redeem at principal + premium. Event happens: the principal
///           goes to the sponsor's beneficiary and notes redeem at the premium only. Void: everyone
///           gets their own money back.
///         Notes are ERC-1155 tokens (id = series id, 6 decimals, 1 note = 1 USDC of principal).
/// @dev    Fully collateralized on both sides at all times: no credit, no margin, no rehypothecation.
///         Pricing comes from the auction, so capacity is not limited by any order book's depth.
///         No role can move escrowed funds; the owner sets the curator, treasury and the fee for
///         FUTURE series, and the curator decides which series may go to auction.
contract ArraBonds is ERC1155, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum SeriesStatus {
        None,
        Pending, // escrowed by the sponsor, waiting for the curator
        Auction,
        Active, // placed; collateral locked until the oracle decides
        Settled,
        Failed, // auction did not reach minPrincipal; everything refunded
        Cancelled // withdrawn by the sponsor or rejected by the curator
    }

    struct SeriesParams {
        string name; // e.g. "Tigers title bonus 2027"
        bytes32 eventId; // registered in the oracle
        bytes32 riskGroup; // events that can fail together share a group; portfolios cap exposure per group
        address beneficiary; // receives the protection if the trigger occurs
        uint256 principal; // protection sought, USDC (6 decimals)
        uint256 minPrincipal; // smallest acceptable placement
        uint16 maxRateBps; // most the sponsor pays, as bps of principal for the whole term
        uint64 auctionEnd; // bids close; must not be later than the event's observeAfter
        bool restricted; // only allow-listed wallets can bid on or hold the notes
    }

    struct Series {
        string name;
        address sponsor;
        address beneficiary;
        bytes32 eventId;
        bytes32 riskGroup;
        uint256 principal;
        uint256 minPrincipal;
        uint256 placed; // principal actually sold
        uint256 totalBid; // all bids, filled or not
        uint256 marginalFill; // principal filled at the clearing rate...
        uint256 marginalDemand; // ...out of this much bid there (pro rata)
        uint16 maxRateBps;
        uint16 clearingRateBps;
        uint16 feeBps; // of the premium, fixed at creation
        uint64 createdAt;
        uint64 auctionEnd;
        bool restricted;
        SeriesStatus status;
        ArraEventOracle.Outcome outcome;
    }

    struct Bid {
        address bidder;
        uint16 rateBps;
        bool settled;
        uint256 amount;
    }

    uint256 public constant BPS = 10_000;
    uint16 public constant TICK_BPS = 25; // rates move in steps of 0.25%
    uint16 public constant MAX_RATE_BPS = 5_000; // 50%: at most 200 ticks to walk at clearing
    uint16 public constant MAX_FEE_BPS = 1_000; // 10% of the premium
    uint256 public constant MIN_BID = 1e6; // 1 USDC

    IERC20 public immutable usdc;
    ArraEventOracle public immutable oracle;

    address public curator;
    address public treasury;
    uint16 public feeBps;

    Series[] internal _series;
    mapping(uint256 seriesId => Bid[]) internal _bids;
    mapping(uint256 seriesId => mapping(uint16 rateBps => uint256)) public demandAt;
    mapping(address => bool) public isEligible;
    /// @notice USDC owed to an address outside of notes (protection, refunds, fees). `claimFor` pays it.
    mapping(address => uint256) public claimable;

    event SeriesCreated(uint256 indexed seriesId, address indexed sponsor, bytes32 indexed eventId, string name, uint256 principal, uint16 maxRateBps, uint64 auctionEnd);
    event AuctionOpened(uint256 indexed seriesId);
    event SeriesCancelled(uint256 indexed seriesId, bool byCurator);
    event BidPlaced(uint256 indexed seriesId, uint256 indexed bidId, address indexed bidder, uint256 amount, uint16 rateBps);
    event AuctionCleared(uint256 indexed seriesId, uint256 placed, uint16 clearingRateBps, uint256 premium, uint256 totalBid);
    event AuctionFailed(uint256 indexed seriesId, uint256 totalBid);
    event BidSettled(uint256 indexed seriesId, uint256 indexed bidId, address indexed bidder, uint256 notes, uint256 refund);
    event SeriesSettled(uint256 indexed seriesId, ArraEventOracle.Outcome outcome, uint256 toBeneficiary);
    event Redeemed(uint256 indexed seriesId, address indexed holder, uint256 notes, uint256 payout);
    event Claimed(address indexed account, uint256 amount);
    event EligibilitySet(address indexed account, bool eligible);
    event CuratorSet(address curator);
    event TreasurySet(address treasury);
    event FeeSet(uint16 feeBps);

    error BadParams();
    error NotCurator();
    error NotSponsor();
    error WrongStatus();
    error AuctionOver();
    error AuctionNotOver();
    error BadRate();
    error BidTooSmall();
    error NotEligible();
    error AlreadySettled();
    error OutcomePending();
    error NothingToClaim();
    error NotAuthorized();

    modifier onlyCurator() {
        if (msg.sender != curator) revert NotCurator();
        _;
    }

    constructor(address owner_, IERC20 usdc_, ArraEventOracle oracle_, address curator_, address treasury_, uint16 feeBps_)
        ERC1155("")
        Ownable(owner_)
    {
        if (treasury_ == address(0) || feeBps_ > MAX_FEE_BPS) revert BadParams();
        usdc = usdc_;
        oracle = oracle_;
        curator = curator_;
        treasury = treasury_;
        feeBps = feeBps_;
    }

    // ------------------------------------------------------------------ admin

    function setCurator(address curator_) external onlyOwner {
        curator = curator_;
        emit CuratorSet(curator_);
    }

    function setTreasury(address treasury_) external onlyOwner {
        if (treasury_ == address(0)) revert BadParams();
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    /// @notice Applies to series created from now on; existing series keep the fee they were created with.
    function setFeeBps(uint16 feeBps_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert BadParams();
        feeBps = feeBps_;
        emit FeeSet(feeBps_);
    }

    function setEligible(address[] calldata accounts, bool eligible) external onlyCurator {
        for (uint256 i; i < accounts.length; i++) {
            isEligible[accounts[i]] = eligible;
            emit EligibilitySet(accounts[i], eligible);
        }
    }

    // ------------------------------------------------------------------ sponsor

    /// @notice Propose a series and escrow its maximum cost (premium at maxRateBps, plus the fee).
    ///         Whatever the auction saves comes back at clearing.
    function createSeries(SeriesParams calldata p) external nonReentrant returns (uint256 seriesId) {
        if (bytes(p.name).length == 0 || bytes(p.name).length > 80 || p.beneficiary == address(0)) revert BadParams();
        if (p.principal < MIN_BID || p.minPrincipal == 0 || p.minPrincipal > p.principal) revert BadParams();
        if (p.maxRateBps == 0 || p.maxRateBps > MAX_RATE_BPS || p.maxRateBps % TICK_BPS != 0) revert BadRate();
        if (oracle.stateOf(p.eventId).status != ArraEventOracle.Status.Open) revert BadParams();
        if (p.auctionEnd <= block.timestamp || p.auctionEnd > oracle.termsOf(p.eventId).observeAfter) revert BadParams();

        seriesId = _series.length;
        Series storage s = _series.push();
        s.name = p.name;
        s.sponsor = msg.sender;
        s.beneficiary = p.beneficiary;
        s.eventId = p.eventId;
        s.riskGroup = p.riskGroup;
        s.principal = p.principal;
        s.minPrincipal = p.minPrincipal;
        s.maxRateBps = p.maxRateBps;
        s.feeBps = feeBps;
        s.createdAt = uint64(block.timestamp);
        s.auctionEnd = p.auctionEnd;
        s.restricted = p.restricted;
        s.status = SeriesStatus.Pending;

        usdc.safeTransferFrom(msg.sender, address(this), _escrowOf(s));
        emit SeriesCreated(seriesId, msg.sender, p.eventId, p.name, p.principal, p.maxRateBps, p.auctionEnd);
    }

    /// @notice The sponsor withdraws, or the curator rejects, a series that has not gone to auction.
    function cancelSeries(uint256 seriesId) external {
        Series storage s = _series[seriesId];
        if (msg.sender != s.sponsor && msg.sender != curator) revert NotSponsor();
        if (s.status != SeriesStatus.Pending) revert WrongStatus();
        s.status = SeriesStatus.Cancelled;
        claimable[s.sponsor] += _escrowOf(s);
        emit SeriesCancelled(seriesId, msg.sender != s.sponsor);
    }

    /// @notice The curator checks that the sponsor really bears the risk and cannot influence the
    ///         event, then opens the series to bids.
    function openAuction(uint256 seriesId) external onlyCurator {
        Series storage s = _series[seriesId];
        if (s.status != SeriesStatus.Pending) revert WrongStatus();
        if (block.timestamp >= s.auctionEnd) revert AuctionOver();
        s.status = SeriesStatus.Auction;
        emit AuctionOpened(seriesId);
    }

    // ------------------------------------------------------------------ auction

    /// @notice Bid `amount` of principal at `rateBps` or better. Fully funded and final: a bid cannot
    ///         be withdrawn before the auction clears.
    function placeBid(uint256 seriesId, uint256 amount, uint16 rateBps) external nonReentrant returns (uint256 bidId) {
        Series storage s = _series[seriesId];
        if (s.status != SeriesStatus.Auction) revert WrongStatus();
        if (block.timestamp >= s.auctionEnd) revert AuctionOver();
        if (amount < MIN_BID) revert BidTooSmall();
        if (rateBps == 0 || rateBps > s.maxRateBps || rateBps % TICK_BPS != 0) revert BadRate();
        if (s.restricted && !isEligible[msg.sender]) revert NotEligible();

        bidId = _bids[seriesId].length;
        _bids[seriesId].push(Bid({bidder: msg.sender, rateBps: rateBps, settled: false, amount: amount}));
        demandAt[seriesId][rateBps] += amount;
        s.totalBid += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit BidPlaced(seriesId, bidId, msg.sender, amount, rateBps);
    }

    /// @notice Clear the auction at the lowest rate that fills the issue. Anyone can call it; the
    ///         result depends only on the bids. Walks at most 200 rate ticks, never the bid list.
    function closeAuction(uint256 seriesId) external {
        Series storage s = _series[seriesId];
        if (s.status != SeriesStatus.Auction) revert WrongStatus();
        if (block.timestamp < s.auctionEnd) revert AuctionNotOver();

        uint256 escrow = _escrowOf(s);
        (uint256 placed, uint16 rate, uint256 fill, uint256 demand) = _clear(seriesId, s);
        if (placed < s.minPrincipal) {
            s.status = SeriesStatus.Failed;
            claimable[s.sponsor] += escrow;
            emit AuctionFailed(seriesId, s.totalBid);
            return;
        }
        s.status = SeriesStatus.Active;
        s.placed = placed;
        s.clearingRateBps = rate;
        s.marginalFill = fill;
        s.marginalDemand = demand;
        uint256 premium = _premium(placed, rate);
        claimable[s.sponsor] += escrow - premium - _fee(premium, s.feeBps);
        emit AuctionCleared(seriesId, placed, rate, premium, s.totalBid);
    }

    /// @notice Turn a bid into notes plus a refund of whatever was not filled. Anyone can call it for
    ///         any bidder; notes and USDC always go to the bidder.
    function settleBid(uint256 seriesId, uint256 bidId) external nonReentrant {
        Series storage s = _series[seriesId];
        Bid storage b = _bids[seriesId][bidId];
        if (b.settled) revert AlreadySettled();
        uint256 notes;
        uint256 kept;
        if (s.status == SeriesStatus.Active || s.status == SeriesStatus.Settled) {
            (notes, kept) = _allocation(s, b);
        } else if (s.status != SeriesStatus.Failed) {
            revert WrongStatus();
        }
        b.settled = true;
        uint256 refund = b.amount - kept;
        address bidder = b.bidder;
        emit BidSettled(seriesId, bidId, bidder, notes, refund);
        if (refund > 0) usdc.safeTransfer(bidder, refund);
        if (notes > 0) _mint(bidder, seriesId, notes, "");
    }

    // ------------------------------------------------------------------ settlement

    /// @notice Apply the oracle's final outcome. Anyone can call it.
    function settleSeries(uint256 seriesId) external {
        Series storage s = _series[seriesId];
        if (s.status != SeriesStatus.Active) revert WrongStatus();
        ArraEventOracle.Outcome o = oracle.outcomeOf(s.eventId);
        if (o == ArraEventOracle.Outcome.None) revert OutcomePending();
        s.status = SeriesStatus.Settled;
        s.outcome = o;

        uint256 premium = _premium(s.placed, s.clearingRateBps);
        uint256 fee = _fee(premium, s.feeBps);
        uint256 toBeneficiary;
        if (o == ArraEventOracle.Outcome.Void) {
            claimable[s.sponsor] += premium + fee;
        } else {
            claimable[treasury] += fee;
            if (o == ArraEventOracle.Outcome.Occurred) {
                toBeneficiary = s.placed;
                claimable[s.beneficiary] += toBeneficiary;
            }
        }
        emit SeriesSettled(seriesId, o, toBeneficiary);
    }

    /// @notice Burn notes of a settled series for their value. The holder, or an approved operator.
    function redeem(uint256 seriesId, uint256 notes, address holder) external nonReentrant returns (uint256 payout) {
        if (holder != msg.sender && !isApprovedForAll(holder, msg.sender)) revert NotAuthorized();
        Series storage s = _series[seriesId];
        if (s.status != SeriesStatus.Settled) revert WrongStatus();
        payout = _noteValue(s, notes);
        _burn(holder, seriesId, notes);
        emit Redeemed(seriesId, holder, notes, payout);
        if (payout > 0) usdc.safeTransfer(holder, payout);
    }

    /// @notice Pay out what an address is owed (protection, refunds, fees). Anyone can trigger it.
    function claimFor(address account) external nonReentrant returns (uint256 amount) {
        amount = claimable[account];
        if (amount == 0) revert NothingToClaim();
        claimable[account] = 0;
        emit Claimed(account, amount);
        usdc.safeTransfer(account, amount);
    }

    // ------------------------------------------------------------------ views

    function seriesCount() external view returns (uint256) {
        return _series.length;
    }

    function getSeries(uint256 seriesId) external view returns (Series memory) {
        return _series[seriesId];
    }

    function bidCount(uint256 seriesId) external view returns (uint256) {
        return _bids[seriesId].length;
    }

    function getBid(uint256 seriesId, uint256 bidId) external view returns (Bid memory) {
        return _bids[seriesId][bidId];
    }

    function getBids(uint256 seriesId, uint256 offset, uint256 limit) external view returns (Bid[] memory out) {
        uint256 n = _bids[seriesId].length;
        if (offset >= n) return out;
        uint256 m = Math.min(limit, n - offset);
        out = new Bid[](m);
        for (uint256 i; i < m; i++) out[i] = _bids[seriesId][offset + i];
    }

    /// @notice Demand per rate tick: element i is the USDC bid at (i + 1) * TICK_BPS.
    function demandCurve(uint256 seriesId) external view returns (uint256[] memory out) {
        uint256 n = _series[seriesId].maxRateBps / TICK_BPS;
        out = new uint256[](n);
        for (uint256 i; i < n; i++) out[i] = demandAt[seriesId][uint16((i + 1) * TICK_BPS)];
    }

    /// @notice Where the auction would clear if it closed now.
    function previewClearing(uint256 seriesId) external view returns (uint256 placed, uint16 rateBps, bool succeeds) {
        Series storage s = _series[seriesId];
        (placed, rateBps,,) = _clear(seriesId, s);
        succeeds = placed >= s.minPrincipal;
    }

    /// @notice Notes and refund a bid gets (or got) from a cleared auction.
    function allocationOf(uint256 seriesId, uint256 bidId) external view returns (uint256 notes, uint256 refund) {
        Series storage s = _series[seriesId];
        Bid storage b = _bids[seriesId][bidId];
        if (s.status == SeriesStatus.Failed) return (0, b.amount);
        if (s.status != SeriesStatus.Active && s.status != SeriesStatus.Settled) revert WrongStatus();
        uint256 kept;
        (notes, kept) = _allocation(s, b);
        refund = b.amount - kept;
    }

    /// @notice Total premium investors earn on a cleared series (excluding the protocol fee).
    function premiumOf(uint256 seriesId) external view returns (uint256) {
        Series storage s = _series[seriesId];
        return _premium(s.placed, s.clearingRateBps);
    }

    /// @notice USDC that `notes` of a settled series redeem for.
    function noteValue(uint256 seriesId, uint256 notes) external view returns (uint256) {
        Series storage s = _series[seriesId];
        if (s.status != SeriesStatus.Settled) revert WrongStatus();
        return _noteValue(s, notes);
    }

    /// @notice What a sponsor must escrow to propose a series.
    function escrowFor(uint256 principal, uint16 maxRateBps) external view returns (uint256) {
        uint256 premium = _premium(principal, maxRateBps);
        return premium + _fee(premium, feeBps);
    }

    // ------------------------------------------------------------------ internals

    function _clear(uint256 seriesId, Series storage s)
        internal
        view
        returns (uint256 placed, uint16 rate, uint256 fill, uint256 demand)
    {
        uint256 want = s.principal;
        for (uint16 r = TICK_BPS; r <= s.maxRateBps; r += TICK_BPS) {
            uint256 d = demandAt[seriesId][r];
            if (d == 0) continue;
            rate = r;
            demand = d;
            fill = Math.min(d, want - placed);
            placed += fill;
            if (placed == want) break;
        }
    }

    /// @dev `notes` rounds down and `kept` rounds up, so rounding dust stays in the contract and the
    ///      collateral behind `placed` can never fall short.
    function _allocation(Series storage s, Bid storage b) internal view returns (uint256 notes, uint256 kept) {
        if (b.rateBps < s.clearingRateBps) return (b.amount, b.amount);
        if (b.rateBps > s.clearingRateBps) return (0, 0);
        notes = Math.mulDiv(b.amount, s.marginalFill, s.marginalDemand);
        kept = Math.mulDiv(b.amount, s.marginalFill, s.marginalDemand, Math.Rounding.Ceil);
    }

    function _noteValue(Series storage s, uint256 notes) internal view returns (uint256 v) {
        if (s.outcome != ArraEventOracle.Outcome.Occurred) v = notes;
        if (s.outcome != ArraEventOracle.Outcome.Void) v += (notes * s.clearingRateBps) / BPS;
    }

    function _premium(uint256 principal, uint16 rateBps) internal pure returns (uint256) {
        return Math.mulDiv(principal, rateBps, BPS, Math.Rounding.Ceil);
    }

    function _fee(uint256 premium, uint16 feeBps_) internal pure returns (uint256) {
        return (premium * feeBps_) / BPS;
    }

    function _escrowOf(Series storage s) internal view returns (uint256) {
        uint256 premium = _premium(s.principal, s.maxRateBps);
        return premium + _fee(premium, s.feeBps);
    }

    /// @dev Restricted notes only move to allow-listed wallets (burns are always allowed).
    function _update(address from, address to, uint256[] memory ids, uint256[] memory values) internal override {
        if (to != address(0) && !isEligible[to]) {
            for (uint256 i; i < ids.length; i++) if (_series[ids[i]].restricted) revert NotEligible();
        }
        super._update(from, to, ids, values);
    }
}
