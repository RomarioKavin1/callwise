// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {CallEscrow} from "../src/CallEscrow.sol";
import {Fixture} from "./CallEscrow.t.sol";

/// The audit's attacks on v1, re-run against v2. Each one must now fail (or cost what it should).

/// A seller contract whose `receive()` burns all the gas it is given, unless told to accept.
contract BurnSeller {
    CallEscrow esc;
    bool public accept;

    constructor(CallEscrow e) payable {
        esc = e;
    }

    function post(bytes32 cm, uint256 cover, uint256 bond, uint8 maxB) external returns (uint256) {
        return esc.postCall{value: bond * maxB + esc.listingFee()}(cm, 3600, cover, bond, maxB);
    }

    function setAccept(bool v) external {
        accept = v;
    }

    function pull() external {
        esc.withdrawOwed();
    }

    receive() external payable {
        if (accept) return;
        uint256 x;
        while (true) x++;
    }
}

/// A buyer contract with a modest `receive()` (one storage write, about 22k gas): well inside PAYOUT_GAS.
contract ModestBuyer {
    uint256 public got;

    receive() external payable {
        got += msg.value;
    }
}

contract AuditTest is Fixture {
    // ------------------------------------------------------------ 1. gas grief

    /// v1: a seller contract burned ~14M gas of whoever settled. v2: each push forwards at most PAYOUT_GAS and
    /// the amount is parked in `owed`.
    function test_audit1_gasGrief_boundedAndOwedCredited() public {
        BurnSeller s = new BurnSeller{value: 10 * HBAR}(esc);
        uint256 id = s.post(esc.commitOf(address(s), true, SALT), COVER, BOND, 3);
        _cover(id, b1);
        (uint80 sr, uint80 er) = _rounds(id, P0, P0 + 1); // HIT: the seller is paid, so its receive() runs
        esc.reveal(id, true, SALT);

        uint256 g = gasleft();
        vm.prank(market);
        esc.settle{gas: 14_900_000}(id, sr, er);
        uint256 used = g - gasleft();

        assertTrue(used < 400_000, "settle gas is bounded");
        assertEq(_outcome(id), HIT, "settled");
        assertEq(esc.owed(address(s)), 3 * BOND + COVER, "the seller's payout is parked in owed");
        assertEq(address(s).balance, 10 * HBAR - 3 * BOND - FEE, "nothing was pushed");
        // it can still collect, paying for its own gas
        s.setAccept(true);
        s.pull();
        assertEq(esc.owed(address(s)), 0, "pulled");
        assertEq(address(s).balance, 10 * HBAR - FEE + COVER, "collected");
    }

    /// Unrevealed path (the PoC's exact shape): settling a MISS on a burn-seller with unsold slots is bounded too.
    function test_audit1_gasGrief_unrevealedMiss() public {
        BurnSeller s = new BurnSeller{value: 10 * HBAR}(esc);
        uint256 id = s.post(bytes32(uint256(1)), COVER, BOND, 1);
        vm.warp(block.timestamp + 3600 + 1800);
        uint256 g = gasleft();
        vm.prank(market);
        esc.settle{gas: 14_900_000}(id, 0, 0);
        assertTrue(g - gasleft() < 300_000, "bounded");
        assertEq(esc.owed(address(s)), BOND, "unsold bond parked");
    }

    /// The cap must not become a new grief: a settler cannot starve the pushes (63/64 rule) to shove an honest
    /// receiver's payout into `owed`. At any gas limit the settle either reverts or pays in full.
    function test_audit1_lowGasSettle_neverParksAnHonestPayout() public {
        ModestBuyer mb = new ModestBuyer();
        uint256 id = _post(true);
        _cover(id, address(mb));
        _cover(id, b1);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 - 1); // MISS: both buyers are paid
        esc.reveal(id, true, SALT);
        bool settled;
        uint256 reverted;
        for (uint256 gas_ = 60_000; gas_ <= 600_000 && !settled; gas_ += 5_000) {
            try esc.settle{gas: gas_}(id, s, e) {
                settled = true;
            } catch {
                reverted++;
                assertEq(_outcome(id), OPEN, "a failed settle leaves the call open");
            }
            assertEq(esc.owed(address(mb)), 0, "never parked");
            assertEq(esc.owed(b1), 0, "never parked");
            assertEq(esc.owed(seller), 0, "never parked");
        }
        assertTrue(settled, "settles once given enough gas");
        assertTrue(reverted > 5, "low-gas attempts reverted");
        assertEq(mb.got(), COVER + BOND, "contract buyer paid by push");
        assertEq(b1.balance, COVER + BOND, "buyer paid by push");
    }

    // ------------------------------------------------------------ 2. two looks at the price

    /// v1: the price in force at expiry said MISS, but a seller who waited for the next round and used the
    /// "first round after expiry" path got a HIT. v2: one price. Settling now or later gives the same MISS, and
    /// the post-expiry round is rejected.
    function test_audit2_oneSettlementPrice() public {
        uint256 now_ = _post(true); // settled straight after expiry
        uint256 later = _post(true); // the seller waits for a better round
        _cover(now_, b1);
        _cover(later, b1);
        uint80 s = feed.push(P0, _posted(now_) + 60);
        uint80 e = feed.push(P0 - 100, _posted(now_) + 3000); // in force at expiry: below start -> UP is a MISS
        vm.warp(_expiry(now_) + 30);
        vm.prank(b1);
        esc.reveal(now_, true, SALT);
        esc.settle(now_, s, e);
        assertEq(_outcome(now_), MISS, "MISS when settled at once");

        vm.warp(block.timestamp + 200);
        uint80 after_ = feed.push(P0 + 100, block.timestamp); // the round the v1 seller waited for
        vm.startPrank(seller);
        esc.reveal(later, true, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.EndRoundAfterExpiry.selector, block.timestamp));
        esc.settle(later, s, after_);
        esc.settle(later, s, e);
        vm.stopPrank();
        assertEq(_outcome(later), MISS, "the same MISS when the seller waits");
        assertEq(b1.balance, 2 * (COVER + BOND), "the buyer is paid on both");
    }

    // ------------------------------------------------------------ 3. stale start price

    /// v1: the start price was the round in force at posting, here an hour old and 5000 below spot. A seller who
    /// saw that posted UP and won when the feed merely caught up. v2: the start is the first round after posting
    /// (the catch-up itself), so the stale gap earns nothing.
    function test_audit3_staleStartIsNoEdge() public {
        uint256 id = _post(true); // "up", because spot (P0) is already above the stale round (P0 - 5000)
        _cover(id, b1);
        uint80 catchUp = feed.push(P0, _posted(id) + 120); // the feed catches up with spot
        uint80 e = feed.push(P0 - 3, _expiry(id) - 30); // then drifts slightly down
        vm.warp(_expiry(id) + 1);
        esc.reveal(id, true, SALT);
        // the stale round cannot be used as the start
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.StartRoundNotAfterPost.selector, _posted(id) - 3600));
        esc.settle(id, stale, e);
        esc.settle(id, catchUp, e);
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(c.startPrice, P0, "start = first round after posting");
        assertEq(uint256(c.outcome), MISS, "v1 would have paid this as a HIT (P0 - 3 > P0 - 5000)");
        assertEq(b1.balance, COVER + BOND, "buyer paid");
    }

    /// If the catch-up round is the only round of the call, it is both start and end: VOID, not a HIT.
    function test_audit3_catchUpOnly_isVoid() public {
        uint256 id = _post(true);
        _cover(id, b1);
        uint80 catchUp = feed.push(P0, _posted(id) + 120);
        vm.warp(_expiry(id) + 1);
        esc.reveal(id, true, SALT);
        esc.settle(id, catchUp, catchUp);
        assertEq(_outcome(id), VOID, "VOID");
        assertEq(_stats(seller)[1], 0, "no hit recorded");
    }

    // ------------------------------------------------------------ 4. early reveal

    /// v1: a buyer holding the salt revealed during the buy window, publishing the direction while slots were on
    /// sale. v2: reveal reverts until expiry, for everyone.
    function test_audit4_earlyRevealReverts() public {
        uint256 id = _post(true);
        _cover(id, b1);
        vm.prank(b1);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.reveal(id, true, SALT); // in the buy window
        vm.warp(esc.getCall(id).buyDeadline + 1);
        vm.prank(seller);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.reveal(id, true, SALT); // while the call runs, even by the seller
        vm.warp(_expiry(id) - 1);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.reveal(id, true, SALT);
        assertTrue(!esc.getCall(id).revealed, "still sealed");
        vm.warp(_expiry(id));
        vm.prank(b1);
        esc.reveal(id, true, SALT); // from expiry on, anyone holding the salt
        assertTrue(esc.getCall(id).revealed, "revealed at expiry");
    }

    // ------------------------------------------------------------ 5. record farming with junk terms

    /// v1: 60 s calls with a 1-tinybar bond moved the public record for the listing fee alone.
    function test_audit5_junkTermsRevert() public {
        bytes32 cm = esc.commitOf(seller, true, SALT);
        vm.startPrank(seller);
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: 1 + FEE}(cm, 60, 1, 1, 1); // the PoC's call
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: MIN_BOND + FEE}(cm, 30 minutes - 1, COVER, MIN_BOND, 1); // horizon just too short
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: MIN_BOND - 1 + FEE}(cm, HOUR, COVER, MIN_BOND - 1, 1); // bond just too small
        // the floor itself is fine
        uint256 id = esc.postCall{value: MIN_BOND + FEE}(cm, 30 minutes, COVER, MIN_BOND, 1);
        vm.stopPrank();
        assertEq(id, FIRST, "posted at the minimum terms");
        assertEq(uint256(esc.MIN_HORIZON()), 30 minutes, "MIN_HORIZON");
        assertEq(esc.minBond(), MIN_BOND, "minBond");
        assertEq(_stats(seller)[0], 1, "only the valid call is in the record");
    }

    /// Farming at the floor now takes a real bond locked for 30 minutes per call, and a quiet feed gives VOIDs.
    function test_audit5_quietFeedFarmGivesVoids() public {
        for (uint256 i; i < 3; i++) {
            uint256 id = _post(seller, true, 30 minutes, 1);
            vm.warp(_expiry(id) + 1);
            esc.reveal(id, true, SALT);
            esc.settle(id, 0, feed.latest());
        }
        uint256[7] memory st = _stats(seller);
        assertEq(st[1], 0, "no hits from a feed that did not move");
        assertEq(st[3], 3, "voids");
    }
}
