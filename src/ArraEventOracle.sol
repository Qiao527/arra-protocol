// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

interface IResultProofs {
    function proofOf(bytes32 eventId)
        external
        view
        returns (bytes32 identifier, address attestor, uint64 timestampS, bytes32 winningSymbolHash);
}

/// @title Arra event oracle
/// @notice Decides whether an event-linked bond's trigger happened. Three independent checks:
///         1. A quorum of settlers votes, each vote carrying a hash of its evidence.
///         2. EVERY proposal waits out a dispute window in which the guardian (owner) can veto it.
///            There is no instant path: a compromised settler set alone cannot take funds unseen.
///         3. If the trigger is a Gemini market, a zkTLS proof recorded in ArraResultProofs overrules
///            the settlers: a proposal that contradicts the proof cannot be finalized.
///         Changes to the settler set or the window sit in a public queue for `adminDelay` first.
/// @dev    Event terms are content-addressed (id = hash of the terms), so they can never be edited
///         after an investor has read them. Nobody, owner included, can set an outcome directly.
contract ArraEventOracle is Ownable2Step {
    enum Outcome {
        None,
        Occurred, // the trigger happened: protection pays, investors lose principal
        NotOccurred, // the trigger did not happen: investors get principal back
        Void // undecidable or cancelled: everyone gets their money back
    }

    enum Status {
        None,
        Open,
        Proposed,
        Final
    }

    struct Terms {
        string trigger; // plain-language trigger, e.g. "LSU wins the 2027 CFP National Championship"
        string source; // where the result is read, e.g. "Gemini NCAAF-CFP-CHAMP / ncaa.com"
        uint64 observeAfter; // no votes before this time: the earliest the result can be known
        uint64 resolveBy; // still undecided after this: anyone can void the event
        bytes32 geminiEventId; // keccak256(Gemini event ticker), or 0 when there is no Gemini market
        bytes32 symbolHash; // keccak256(instrumentSymbol) whose YES means "trigger occurred", or 0
    }

    struct EventState {
        Status status;
        Outcome outcome; // proposed, then final
        uint32 round; // bumps on veto / overturn, invalidating earlier votes
        uint64 finalizableAt; // fixed at proposal time: later config changes cannot shorten it
        bytes32 evidenceHash;
    }

    struct Config {
        address[] settlers;
        uint8 threshold;
        uint64 disputeWindow;
        uint64 eta; // earliest execution time; 0 = nothing queued
    }

    uint256 public constant MAX_SETTLERS = 21;

    /// @notice Reads zkTLS proofs of Gemini results; address(0) disables the proof check.
    IResultProofs public immutable proofs;
    /// @notice Delay between queueing and executing a change to settlers, threshold or window.
    uint64 public immutable adminDelay;
    /// @notice Extra wait for a missing zkTLS proof before a proposal can finalize without one.
    uint64 public immutable proofGrace;

    uint64 public disputeWindow;
    uint8 public threshold;
    uint64 public epoch; // bumps with the settler set; votes only count within their own epoch
    address[] internal _settlers;
    mapping(uint64 epoch => mapping(address => bool)) internal _isSettler;
    Config internal _queued;

    mapping(bytes32 => Terms) internal _terms;
    mapping(bytes32 => EventState) internal _state;
    mapping(bytes32 voteKey => mapping(address => bool)) internal _voted;
    mapping(bytes32 voteKey => mapping(Outcome => uint8)) internal _votes;

    event EventRegistered(bytes32 indexed eventId, string trigger, string source, uint64 observeAfter, uint64 resolveBy);
    event Voted(bytes32 indexed eventId, address indexed settler, Outcome outcome, bytes32 evidenceHash, uint32 round);
    event Proposed(bytes32 indexed eventId, Outcome outcome, bytes32 evidenceHash, uint64 finalizableAt);
    event Vetoed(bytes32 indexed eventId, uint32 newRound);
    event Overturned(bytes32 indexed eventId, Outcome claimed, uint32 newRound);
    event Finalized(bytes32 indexed eventId, Outcome outcome, bytes32 evidenceHash, bool proven);
    event ConfigQueued(address[] settlers, uint8 threshold, uint64 disputeWindow, uint64 eta);
    event ConfigCancelled();
    event ConfigExecuted(address[] settlers, uint8 threshold, uint64 disputeWindow, uint64 epoch);

    error BadTerms();
    error UnknownEvent();
    error NotSettler();
    error NotOpen();
    error NotProposed();
    error TooEarly();
    error TooLate();
    error BadOutcome();
    error AlreadyVoted();
    error ProofPending();
    error ContradictsProof();
    error NothingToOverturn();
    error BadConfig();
    error NothingQueued();

    constructor(
        address owner_,
        IResultProofs proofs_,
        address[] memory settlers_,
        uint8 threshold_,
        uint64 disputeWindow_,
        uint64 adminDelay_,
        uint64 proofGrace_
    ) Ownable(owner_) {
        proofs = proofs_;
        adminDelay = adminDelay_;
        proofGrace = proofGrace_;
        _applyConfig(settlers_, threshold_, disputeWindow_);
    }

    // ------------------------------------------------------------------ events

    function eventIdOf(Terms calldata t) public pure returns (bytes32) {
        return keccak256(abi.encode(t.trigger, t.source, t.observeAfter, t.resolveBy, t.geminiEventId, t.symbolHash));
    }

    /// @notice Register a trigger. Permissionless: the id commits to every term, and a bond on it still
    ///         needs the curator's approval. Registering the same terms twice returns the same id.
    function registerEvent(Terms calldata t) external returns (bytes32 eventId) {
        if (bytes(t.trigger).length == 0 || bytes(t.trigger).length > 280 || bytes(t.source).length > 280) revert BadTerms();
        if (t.observeAfter <= block.timestamp || t.resolveBy <= t.observeAfter) revert BadTerms();
        if ((t.geminiEventId == 0) != (t.symbolHash == 0)) revert BadTerms();
        eventId = eventIdOf(t);
        if (_state[eventId].status != Status.None) return eventId;
        _terms[eventId] = t;
        _state[eventId].status = Status.Open;
        emit EventRegistered(eventId, t.trigger, t.source, t.observeAfter, t.resolveBy);
    }

    // ------------------------------------------------------------------ resolution

    function vote(bytes32 eventId, Outcome outcome, bytes32 evidenceHash) external {
        if (!_isSettler[epoch][msg.sender]) revert NotSettler();
        if (outcome == Outcome.None) revert BadOutcome();
        EventState storage e = _state[eventId];
        if (e.status != Status.Open) revert NotOpen();
        if (block.timestamp < _terms[eventId].observeAfter) revert TooEarly();

        bytes32 key = _voteKey(eventId, e.round);
        if (_voted[key][msg.sender]) revert AlreadyVoted();
        _voted[key][msg.sender] = true;
        uint8 n = ++_votes[key][outcome];
        emit Voted(eventId, msg.sender, outcome, evidenceHash, e.round);

        if (n >= threshold) {
            e.status = Status.Proposed;
            e.outcome = outcome;
            e.evidenceHash = evidenceHash;
            e.finalizableAt = uint64(block.timestamp) + disputeWindow;
            emit Proposed(eventId, outcome, evidenceHash, e.finalizableAt);
        }
    }

    /// @notice Guardian veto inside the dispute window: votes reset and the settlers must vote again.
    function veto(bytes32 eventId) external onlyOwner {
        EventState storage e = _state[eventId];
        if (e.status != Status.Proposed) revert NotProposed();
        if (block.timestamp >= e.finalizableAt) revert TooLate();
        emit Vetoed(eventId, _reopen(e));
    }

    /// @notice Anyone can throw out a proposal that contradicts a recorded zkTLS proof.
    function overturn(bytes32 eventId) external {
        EventState storage e = _state[eventId];
        if (e.status != Status.Proposed) revert NotProposed();
        Outcome proven = provenOutcome(eventId);
        if (proven == Outcome.None || proven == e.outcome) revert NothingToOverturn();
        Outcome claimed = e.outcome;
        emit Overturned(eventId, claimed, _reopen(e));
    }

    /// @notice After the dispute window anyone can finalize. A recorded proof must agree; a missing
    ///         one (Gemini triggers only) adds `proofGrace` so there is time to produce it.
    function finalize(bytes32 eventId) external {
        EventState storage e = _state[eventId];
        if (e.status != Status.Proposed) revert NotProposed();
        if (block.timestamp < e.finalizableAt) revert TooEarly();
        Outcome proven = provenOutcome(eventId);
        if (proven == Outcome.None) {
            if (_proofExpected(eventId) && block.timestamp < uint256(e.finalizableAt) + proofGrace) revert ProofPending();
        } else if (proven != e.outcome) {
            revert ContradictsProof();
        }
        e.status = Status.Final;
        emit Finalized(eventId, e.outcome, e.evidenceHash, proven != Outcome.None);
    }

    /// @notice Escape hatch: an event still undecided at `resolveBy` is void, so money is never stuck.
    function voidStale(bytes32 eventId) external {
        EventState storage e = _state[eventId];
        if (e.status != Status.Open) revert NotOpen();
        if (block.timestamp < _terms[eventId].resolveBy) revert TooEarly();
        e.status = Status.Final;
        e.outcome = Outcome.Void;
        emit Finalized(eventId, Outcome.Void, bytes32(0), false);
    }

    // ------------------------------------------------------------------ timelocked config

    function queueConfig(address[] calldata settlers_, uint8 threshold_, uint64 disputeWindow_) external onlyOwner {
        _checkConfig(settlers_, threshold_);
        uint64 eta = uint64(block.timestamp) + adminDelay;
        _queued = Config(settlers_, threshold_, disputeWindow_, eta);
        emit ConfigQueued(settlers_, threshold_, disputeWindow_, eta);
    }

    function cancelConfig() external onlyOwner {
        if (_queued.eta == 0) revert NothingQueued();
        delete _queued;
        emit ConfigCancelled();
    }

    function executeConfig() external onlyOwner {
        Config memory q = _queued;
        if (q.eta == 0) revert NothingQueued();
        if (block.timestamp < q.eta) revert TooEarly();
        delete _queued;
        _applyConfig(q.settlers, q.threshold, q.disputeWindow);
    }

    // ------------------------------------------------------------------ views

    function termsOf(bytes32 eventId) external view returns (Terms memory) {
        return _terms[eventId];
    }

    function stateOf(bytes32 eventId) external view returns (EventState memory) {
        return _state[eventId];
    }

    /// @notice The final outcome, or None while undecided.
    function outcomeOf(bytes32 eventId) external view returns (Outcome) {
        EventState storage e = _state[eventId];
        return e.status == Status.Final ? e.outcome : Outcome.None;
    }

    /// @notice What the recorded zkTLS proof says, or None when there is no proof.
    function provenOutcome(bytes32 eventId) public view returns (Outcome) {
        if (!_proofExpected(eventId)) return Outcome.None;
        Terms storage t = _terms[eventId];
        (bytes32 identifier,,, bytes32 winner) = proofs.proofOf(t.geminiEventId);
        if (identifier == 0) return Outcome.None;
        return winner == t.symbolHash ? Outcome.Occurred : Outcome.NotOccurred;
    }

    function votesFor(bytes32 eventId, Outcome outcome) external view returns (uint8) {
        return _votes[_voteKey(eventId, _state[eventId].round)][outcome];
    }

    function settlers() external view returns (address[] memory) {
        return _settlers;
    }

    function isSettler(address a) external view returns (bool) {
        return _isSettler[epoch][a];
    }

    function queuedConfig() external view returns (Config memory) {
        return _queued;
    }

    // ------------------------------------------------------------------ internals

    function _proofExpected(bytes32 eventId) internal view returns (bool) {
        return address(proofs) != address(0) && _terms[eventId].symbolHash != 0;
    }

    function _reopen(EventState storage e) internal returns (uint32) {
        e.status = Status.Open;
        e.outcome = Outcome.None;
        e.evidenceHash = bytes32(0);
        e.finalizableAt = 0;
        return ++e.round;
    }

    /// @dev Keyed by epoch too, so votes cast under an earlier settler set simply stop counting.
    function _voteKey(bytes32 eventId, uint32 round) internal view returns (bytes32) {
        return keccak256(abi.encode(eventId, round, epoch));
    }

    function _checkConfig(address[] memory s, uint8 threshold_) internal pure {
        // A strict majority: two disjoint groups can never both reach the threshold.
        if (s.length == 0 || s.length > MAX_SETTLERS || threshold_ > s.length || uint256(threshold_) * 2 <= s.length) revert BadConfig();
        for (uint256 i; i < s.length; i++) {
            if (s[i] == address(0)) revert BadConfig();
            for (uint256 j; j < i; j++) if (s[i] == s[j]) revert BadConfig();
        }
    }

    function _applyConfig(address[] memory s, uint8 threshold_, uint64 disputeWindow_) internal {
        _checkConfig(s, threshold_);
        uint64 ep = ++epoch;
        for (uint256 i; i < s.length; i++) _isSettler[ep][s[i]] = true;
        _settlers = s;
        threshold = threshold_;
        disputeWindow = disputeWindow_;
        emit ConfigExecuted(s, threshold_, disputeWindow_, ep);
    }
}
