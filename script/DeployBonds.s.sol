// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ArraEventOracle, IResultProofs} from "../src/ArraEventOracle.sol";
import {ArraBonds} from "../src/ArraBonds.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";

/// Arc testnet:
///   OWNER=0x.. CURATOR=0x.. TREASURY=0x.. SETTLERS=0xA,0xB,0xC RESULT_PROOFS=0x.. \
///     forge script script/DeployBonds.s.sol --rpc-url $ARC_TESTNET_RPC_URL --broadcast --private-key $PRIVATE_KEY
/// Local (anvil): add USE_MOCK_USDC=true
contract DeployBonds is Script {
    address constant ARC_USDC = 0x3600000000000000000000000000000000000000;

    function run() external {
        address owner = vm.envAddress("OWNER");
        address curator = vm.envAddress("CURATOR");
        address treasury = vm.envAddress("TREASURY");
        address[] memory settlers = vm.envAddress("SETTLERS", ",");
        address proofs = vm.envOr("RESULT_PROOFS", address(0));
        uint8 threshold = uint8(vm.envOr("SETTLER_THRESHOLD", uint256(2)));
        uint64 window = uint64(vm.envOr("DISPUTE_WINDOW_SEC", uint256(1 days)));
        uint64 adminDelay = uint64(vm.envOr("ADMIN_DELAY_SEC", uint256(2 days)));
        uint64 proofGrace = uint64(vm.envOr("PROOF_GRACE_SEC", uint256(1 days)));
        uint16 feeBps = uint16(vm.envOr("FEE_BPS", uint256(500))); // 5% of the premium

        vm.startBroadcast();
        address usdc = ARC_USDC;
        if (vm.envOr("USE_MOCK_USDC", false)) {
            usdc = address(new MockUSDC());
            console.log("MockUSDC:", usdc);
        }
        ArraEventOracle oracle = new ArraEventOracle(owner, IResultProofs(proofs), settlers, threshold, window, adminDelay, proofGrace);
        ArraBonds bonds = new ArraBonds(owner, IERC20(usdc), oracle, curator, treasury, feeBps);
        vm.stopBroadcast();

        console.log("ArraEventOracle:", address(oracle));
        console.log("ArraBonds:", address(bonds));
        console.log("USDC:", usdc);
    }
}
