'use strict';

/**
 * Gnosis Safe contract addresses, in one place.
 *
 * [AUDIT FIX 2026-12-07] deploy-gnosis-safe.js and verify-sepolia-safe-multisig.js each
 * hardcoded their own Safe constants and had drifted apart. On Sepolia the deploy script's
 * proxyFactory, fallbackHandler and multiSend addresses have NO code at all, so it could
 * never create a Safe (its runtime getCode gate turned that into a hard failure).
 *
 * Verified on Sepolia on 2026-12-07 by read-only probes (no credentials, no writes):
 *
 *   proxyFactory     0x4e1DCf7A...ec67   3054 B   proxyCreationCode() -> 486 B
 *   fallbackHandler  0xfd0732Dc...Ec99   5637 B
 *   singleton        0x29fcb43b...c762   24421 B  VERSION() == "1.4.1"
 *   multiSend        0xA238CBeb...7761   629 B    reverts "MultiSend should only be called via delegatecall"
 *   createCall       0x9b35Af71...1A52   1099 B   performCreate(0,"0x") returns a created address
 *
 * Deliberately NOT changed:
 *   - The Sepolia singleton stays 0x29fcb43b... (the deploy script's original value).
 *     0x41675C09... also has code, also reports VERSION()=="1.4.1", and also works with the
 *     verified factory (createProxyWithNonce succeeds for both), so there is no evidence-based
 *     reason to switch the production singleton. An earlier revision of this file switched it
 *     on an unverified inference; that was reverted.
 *   - multiSendCallOnly and signMessageLib keep their original addresses. No script ever calls
 *     them; they are only written into the deployment record, and their identity could not be
 *     confirmed from here (multiSendCallOnly does NOT emit the delegatecall guard that a real
 *     MultiSendCallOnly would). See identityVerified.
 *
 * Mainnet entries are the repository's original values and were NOT verified from this machine;
 * deploy-gnosis-safe.js checks code presence at runtime, and its chain allow-list does not
 * currently include mainnet.
 */

const SAFE_VERSION = '1.4.1';

const SAFE_ADDRESSES = {
  11155111: {
    singleton: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
    proxyFactory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
    fallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
    multiSend: '0xA238CBeb142c10Ef7Ad8442C6D1f9E89e07e7761',
    multiSendCallOnly: '0x9641d764fc13c8B624c04430C7356C1C7C8102e2',
    signMessageLib: '0xd53cd0aB83D845Ac265BE939c57F53AD838012c9',
    createCall: '0x9b35Af71d77eaf8d7e40252370304687390A1A52',
    identityVerified: {
      singleton: true,
      proxyFactory: true,
      fallbackHandler: true,
      multiSend: true,
      multiSendCallOnly: false,
      signMessageLib: false,
      createCall: true,
    },
  },
  1: {
    // Unverified: this machine can only reach Sepolia. Values are the repository's originals.
    singleton: '0x41675C099F32341bf84BFc5382aF534df5C7461a',
    proxyFactory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec23',
    fallbackHandler: '0xfd0732Dc9E303f09fCEf3a0648e6da93ee8886E3',
    multiSend: '0x38869bf66a61cF6bDB9B8028a8F5afB2bD1f6D2d',
    multiSendCallOnly: '0x9641d764fc13c8B624c04430C7356C1C7C8102e2',
    signMessageLib: '0xd53cd0aB83D845Ac265BE939c57F53AD838012c9',
    createCall: '0x9b35Af71d77eaf8d7e40252370304687390A1A52',
    identityVerified: {},
  },
  31337: {
    // Fresh instances are deployed on a local chain; see deploySafeContracts().
    singleton: null,
    proxyFactory: null,
    fallbackHandler: null,
    identityVerified: {},
  },
};

// Required for createProxyWithNonce to work at all.
const REQUIRED_SAFE_KEYS = ['singleton', 'proxyFactory', 'fallbackHandler'];
// Recorded for later use only; not needed to create the Safe, and never called by any script.
const OPTIONAL_SAFE_KEYS = ['multiSend', 'multiSendCallOnly', 'signMessageLib', 'createCall'];

module.exports = { SAFE_ADDRESSES, SAFE_VERSION, REQUIRED_SAFE_KEYS, OPTIONAL_SAFE_KEYS };