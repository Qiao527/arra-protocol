// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ArraEventOracle, IResultProofs} from "../src/ArraEventOracle.sol";
import {ArraBonds} from "../src/ArraBonds.sol";
import {ArraTranches} from "../src/ArraTranches.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";

/// End-to-end sanity of the whole bond stack: auction, tranche portfolio, both outcomes, waterfall.
contract BondsSmokeTest is Test {
    MockUSDC usdc;
    ArraEventOracle oracle;
    ArraBonds bonds;
    address owner = makeAddr("owner");
    address curator = makeAddr("curator");
    address treasury = makeAddr("treasury");
    address sponsor = makeAddr("sponsor");
    address manager = makeAddr("manager");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address[] s;

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new MockUSDC();
        for (uint256 i; i < 3; i++) s.push(makeAddr(string.concat("settler", vm.toString(i))));
        oracle = new ArraEventOracle(owner, IResultProofs(address(0)), s, 2, 1 days, 2 days, 1 days);
        bonds = new ArraBonds(owner, usdc, oracle, curator, treasury, 500);
        address[5] memory who = [sponsor, manager, alice, bob, address(this)];
        for (uint256 i; i < who.length; i++) {
            usdc.mint(who[i], 100_000_000e6);
            vm.prank(who[i]);
            usdc.approve(address(bonds), type(uint256).max);
        }
    }

    function _series(string memory trig, uint256 principal, bytes32 group) internal returns (uint256 id, bytes32 ev) {
        ev = oracle.registerEvent(ArraEventOracle.Terms(trig, "source", uint64(block.timestamp + 30 days), uint64(block.timestamp + 60 days), 0, 0));
        vm.prank(sponsor);
        id = bonds.createSeries(ArraBonds.SeriesParams(trig, ev, group, sponsor, principal, principal / 2, 2_000, uint64(block.timestamp + 10 days), false));
        vm.prank(curator);
        bonds.openAuction(id);
    }

    function _resolve(bytes32 ev, ArraEventOracle.Outcome o) internal {
        vm.prank(s[0]);
        oracle.vote(ev, o, "x");
        vm.prank(s[1]);
        oracle.vote(ev, o, "x");
        vm.warp(block.timestamp + 1 days);
        oracle.finalize(ev);
    }

    function test_FullLifecycle() public {
        ArraTranches pool = new ArraTranches("Arra One", bonds, manager, ArraTranches.Limits(2_000, 600, 5_000, 5_000, 100, uint64(block.timestamp + 1 days), uint64(block.timestamp + 20 days), uint64(block.timestamp + 70 days)));
        vm.startPrank(alice);
        usdc.approve(address(pool), type(uint256).max);
        pool.subscribe(false, 400_000e6);
        vm.stopPrank();
        vm.startPrank(bob);
        usdc.approve(address(pool), type(uint256).max);
        pool.subscribe(true, 1_600_000e6);
        vm.stopPrank();

        (uint256 a, bytes32 ea) = _series("A happens", 3_000_000e6, "g1");
        (uint256 b, bytes32 eb) = _series("B happens", 1_000_000e6, "g2");
        vm.warp(block.timestamp + 2 days);
        vm.startPrank(manager);
        pool.bid(a, 1_000_000e6, 1_000);
        pool.bid(b, 1_000_000e6, 1_200);
        vm.stopPrank();
        vm.prank(alice);
        bonds.placeBid(a, 1_000_000e6, 1_200);
        vm.prank(bob);
        bonds.placeBid(a, 3_000_000e6, 1_200);

        vm.warp(block.timestamp + 9 days);
        bonds.closeAuction(a);
        assertEq(bonds.getSeries(a).clearingRateBps, 1_200);
        assertEq(bonds.premiumOf(a), 360_000e6);
        pool.sync(a);
        pool.sync(b);
        bonds.settleBid(a, 1);
        bonds.settleBid(a, 2);
        assertEq(bonds.balanceOf(alice, a), 500_000e6); // 2.0M left for 4.0M bid at the clearing rate
        assertEq(bonds.balanceOf(bob, a), 1_500_000e6);

        vm.warp(block.timestamp + 25 days);
        _resolve(ea, ArraEventOracle.Outcome.NotOccurred);
        _resolve(eb, ArraEventOracle.Outcome.Occurred);
        pool.collect(a);
        pool.collect(b);
        pool.close();
        // 2.0M raised: +120k premium on A, -1.0M principal +120k premium on B => 1.24M left, all to senior.
        assertEq(pool.seniorPot(), 1_240_000e6);
        assertEq(pool.juniorPot(), 0);

        vm.startPrank(alice);
        bonds.redeem(a, 500_000e6, alice);
        vm.stopPrank();
        vm.startPrank(bob);
        bonds.redeem(a, 1_500_000e6, bob);
        pool.redeem(true, 1_600_000e6);
        vm.stopPrank();
        bonds.claimFor(sponsor);
        bonds.claimFor(treasury);
        assertEq(usdc.balanceOf(treasury), 24_000e6); // 5% of 480k premium
        assertEq(usdc.balanceOf(address(bonds)), 0);
        assertEq(usdc.balanceOf(address(pool)), 0);
    }
}
