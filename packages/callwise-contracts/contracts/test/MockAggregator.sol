// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Chainlink proxy mock with phase-encoded round ids: roundId = (phase << 64) | aggregatorRound.
contract MockAggregator {
    struct Round {
        int256 answer;
        uint256 updatedAt;
        bool exists;
    }

    uint16 public phase = 1;
    uint64 public aggRound;
    mapping(uint80 => Round) public rounds;
    uint80 public latest;

    function id(uint16 p, uint64 r) public pure returns (uint80) {
        return uint80((uint256(p) << 64) | r);
    }

    /// Push a new round in the current phase at `updatedAt`.
    function push(int256 answer, uint256 updatedAt) public returns (uint80 rid) {
        aggRound++;
        rid = id(phase, aggRound);
        rounds[rid] = Round(answer, updatedAt, true);
        latest = rid;
    }

    /// Switch to a new aggregator phase; its first round is aggregatorRound 1.
    function newPhase(int256 answer, uint256 updatedAt) external returns (uint80) {
        phase++;
        aggRound = 0;
        return push(answer, updatedAt);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = rounds[latest];
        return (latest, r.answer, r.updatedAt, r.updatedAt, latest);
    }

    function getRoundData(uint80 rid) external view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = rounds[rid];
        require(r.exists, "No data present");
        return (rid, r.answer, r.updatedAt, r.updatedAt, rid);
    }
}
