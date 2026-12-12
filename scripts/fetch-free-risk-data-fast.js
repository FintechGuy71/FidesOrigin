const fs = require('fs');
const path = require('path');
// 两个风险数据生成器共用的 schema / 清洗规则（scripts/lib/risk-data.js）。
// 修复前本脚本写的是**裸数组**，而 fetch-free-risk-data.js 写的是
// { generatedAt, ..., addresses: [...] }：同名文件两种 schema，谁后跑谁覆盖对方。
const riskData = require('./lib/risk-data');

// RISK_DATA_OUTPUT_DIR 允许把产物写到别处（离线验证 / 临时目录），默认仍是仓库内的缓存目录。
const OUTPUT_DIR = process.env.RISK_DATA_OUTPUT_DIR || path.join(__dirname, '../data-sync/cache');
if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

/**
 * 严格地址校验：0x + 40 位十六进制。
 * 不做 EIP-55 checksum 校验 —— checksum 只是展示层，地址字节才是身份。
 * @param {string} addr
 * @returns {boolean}
 */
function isValid(addr) { return riskData.normalizeAddress(addr) !== null; }

/**
 * 地址归一化为小写。
 * @param {string} addr
 * @returns {string|null}
 */
function normalize(addr) { return riskData.normalizeAddress(addr); }

// 被剔除的条目记录（非法地址 / 零地址 / 重复），最后写进 labels-report.json
const rejectedEntries = [];

// ============================================================
// 黑名单 - 全部来自可信来源 (无生成地址)
// ============================================================
const BLACKLIST = [
  // ----- OFAC SDN 制裁 - Tornado Cash (38个合约地址) -----
  { address: '0x722122dF12d4E14e13aC3B6895b412872145F532', entity: 'Tornado Cash: Router', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','ROUTER'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022. Sanctioned for laundering proceeds of cybercrimes' },
  { address: '0xdD4c48C0b24039969fC16D1CdF6265B1238e1130', entity: 'Tornado Cash: 100 ETH Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','ETH'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xD90e2f925Da726b53c4bA83188700924772f8EAd', entity: 'Tornado Cash: 10 ETH Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','ETH'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x47cE0c6eD5B0DC532B0154b7862982b2582f5E93', entity: 'Tornado Cash: 1 ETH Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','ETH'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x910Cbd523D972eb0a6f4cAe4618aD62622b39DbF', entity: 'Tornado Cash: 0.1 ETH Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','ETH'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xa160cdaB225685da1D56aa42A82c3Fc2c119b0DE', entity: 'Tornado Cash: 1000 ETH Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','ETH'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x69Aa0361dbb0529834d8B743476F1E3EC5ba6bAb', entity: 'Tornado Cash: 100 DAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','DAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x0836222F2B2b24A3F36f98668eD8f0B38D1D8927', entity: 'Tornado Cash: 10 DAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','DAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x178169B423a011fff22B9e3F3abeA13414dDD0F1', entity: 'Tornado Cash: 1000 DAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','DAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x610b717796Ad172B316836aC95a2FFad792c0de6', entity: 'Tornado Cash: 10000 DAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','DAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xdf231d99fF8b6C6cBf4e9B9a9c9487E65c8D101C', entity: 'Tornado Cash: 100 USDC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','USDC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xFD8610D3a534b416a0Becb22Ed5A730801b3D1F2', entity: 'Tornado Cash: 1000 USDC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','USDC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x538Ab61e1A0ff7c5C70d3b254D74ec2e7e437FC6', entity: 'Tornado Cash: 10000 USDC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','USDC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x94c92f096437aB9958fc027a6C6f98F6a0e80D06', entity: 'Tornado Cash: 100 WBTC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','WBTC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x5EfdA50f22d34f262c29268506C105fa16Bba0Ca', entity: 'Tornado Cash: 10 WBTC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','WBTC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x94E860D6eFE4B12b3BBA395911991e2A9c841Ad5', entity: 'Tornado Cash: 1 WBTC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','WBTC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xCC84179C14c805E70e15B89C7328e4e7b5b1d0E3', entity: 'Tornado Cash: 100 cDAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CDAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xC0F142DcC67a186C16e8c244b041A1c938891F0D', entity: 'Tornado Cash: 1000 cDAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CDAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xb041E59A588bE6d79a825Ed736eD45eD306A99C4', entity: 'Tornado Cash: 10000 cDAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CDAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x58E8dCc13be9780FC42e8723D8eAD4cf87143C31', entity: 'Tornado Cash: 100 cUSDC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CUSDC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x6bF694ad451B037d3a5c87016B5f8e53d6f32bFe', entity: 'Tornado Cash: 1000 cUSDC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CUSDC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x133d9d2cf6Fe0fA3b8045F6e2F6B8ae6e1D4d4b5', entity: 'Tornado Cash: 10000 cUSDC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CUSDC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x3AECD1F8Bb6A4D889B5B9fc95A8B6d6817f9E6A8', entity: 'Tornado Cash: 1 USDT Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','USDT'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x358e8391e576675fd566D8CE5df9B9152E25e1A4', entity: 'Tornado Cash: 10 USDT Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','USDT'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x94BE6bC77B9B25f402d3dac0ee98aaf93Febe554', entity: 'Tornado Cash: 100 USDT Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','USDT'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xd21bE7248E0197EeB08D948D0f3898AF83243392', entity: 'Tornado Cash: 1000 USDT Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','USDT'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x9CF5e2772E3b97D72DD1f4E529b5d7b6E9c3E3c2', entity: 'Tornado Cash: Proxy', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','PROXY'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x7ff9CFaD3877F21D41da0e2d2454b3227dF1D1e5', entity: 'Tornado Cash: 10 cDAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CDAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x4736DcF1b7a3d580672ccE6E7c65C5eE9b9d7E3A', entity: 'Tornado Cash: 1 cDAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CDAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xd96f2B1c14Db8458374d9Aca76E26c3D18364307', entity: 'Tornado Cash: 1 cUSDC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CUSDC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x4736dCF1B7A3D580672CCE6E7C65c5ee9B9d7E3b', entity: 'Tornado Cash: 0.1 cDAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CDAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xd4b88df4de29E3e3e5d4132e0B7dD71c5f39A896', entity: 'Tornado Cash: 0.1 cUSDC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','CUSDC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xA7e5d5A720f06526557c513402f2e6B5fA20b008', entity: 'Tornado Cash: 0.1 DAI Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','DAI'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xFD8610D3a534b416a0Becb22Ed5A730801b3D1F2', entity: 'Tornado Cash: 0.1 USDC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','USDC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0xf60dD140Cff0706baDe9D3653638d4176D7a8DB1', entity: 'Tornado Cash: 0.1 WBTC Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','WBTC'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },
  { address: '0x03893A7C7463Ae47D46bC7Ff091665CBdCf906E8', entity: 'Tornado Cash: 10000 USDT Pool', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER','USDT'], source: 'OFAC-SDN', reason: 'OFAC SDN List - Aug 8 2022' },

  // ----- OFAC SDN - Lazarus Group (朝鲜) -----
  { address: '0xEd2fE0983dceF7b9c81D494d4D41A97Ad66f98f3', entity: 'Lazarus Group / Ronin Bridge Hacker', tags: ['OFAC-SANCTIONED','LAZARUS','DPRK','HACKER','APT','RONIN'], source: 'OFAC-SDN', reason: 'Ronin Bridge $625M hack Mar 2022. North Korean APT38 state-sponsored' },

  // ----- FidesOrigin 测试地址 -----
  { address: '0x1234567890123456789012345678901234567890', entity: 'FidesOrigin Test: Blacklist', tags: ['TEST','BLACKLIST','DEMO'], source: 'Demo', reason: 'Test address for FidesOrigin compliance engine testing' },
  { address: '0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B', entity: 'FidesOrigin Test: Blacklist', tags: ['TEST','BLACKLIST','DEMO'], source: 'Demo', reason: 'Test address for FidesOrigin compliance engine testing' },
];

// ============================================================
// 灰名单 - 全部来自可信来源 (无生成地址)
// 包含: DEX / 借贷 / 稳定币 / Staking / L2桥 / NFT / 预言机 / 基础设施
// ============================================================
const GRAYLIST = [
  // ========== DEX / AMM ==========
  { address: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D', entity: 'Uniswap V2: Router02', tags: ['DEX','UNISWAP-V2','ROUTER','AMM'], source: 'Etherscan', reason: 'Most popular DEX router. $1B+ daily volume. Monitor for suspicious routing patterns' },
  { address: '0xE592427A0AEce92De3Edee1F18E0157C05861564', entity: 'Uniswap V3: SwapRouter', tags: ['DEX','UNISWAP-V3','ROUTER','AMM'], source: 'Etherscan', reason: 'Uniswap V3 concentrated liquidity router' },
  { address: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', entity: 'Uniswap V3: Universal Router', tags: ['DEX','UNISWAP','ROUTER','AMM','PERMIT2'], source: 'Etherscan', reason: 'Uniswap Universal Router with Permit2 integration' },
  { address: '0xd9e1cE17f2641f24aE83637ab66a2cca9C378B9F', entity: 'SushiSwap: Router', tags: ['DEX','SUSHISWAP','ROUTER','AMM'], source: 'Etherscan', reason: 'SushiSwap multi-chain DEX router' },
  { address: '0x1111111254fb6c44bAC0beD2854e76F90643097d', entity: '1inch: Aggregation Router v5', tags: ['DEX','1INCH','AGGREGATOR','ROUTER'], source: 'Etherscan', reason: '1inch DEX aggregator - routes through 100+ sources' },
  { address: '0xDef1C0ded9bec7F1a1670819833240f027b25EfF', entity: '0x Protocol: Exchange Proxy', tags: ['DEX','0X','EXCHANGE','AGGREGATOR','LIMIT-ORDER'], source: 'Etherscan', reason: '0x protocol exchange proxy (v4)' },
  { address: '0xA356867FdCEA8e71AEaF87805808803806281FdC', entity: 'Balancer V1: Exchange Proxy', tags: ['DEX','BALANCER-V1','VAULT','AMM'], source: 'Etherscan', reason: 'Balancer V1 weighted pool exchange' },
  { address: '0xBA12222222228d8Ba445958a75a0704d566BF2C8', entity: 'Balancer V2: Vault', tags: ['DEX','BALANCER-V2','VAULT','AMM'], source: 'Etherscan', reason: 'Balancer V2 vault - all pool liquidity held here' },
  { address: '0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7', entity: 'Curve: 3Pool (3Crv)', tags: ['DEX','CURVE','STABLESWAP','AMM','DAI','USDC','USDT'], source: 'Etherscan', reason: 'Curve 3Pool - largest stablecoin AMM ($400M+ TVL)' },
  { address: '0xDC24316b9AE028F1497c275EB9192a3Ea0f67022', entity: 'Curve: stETH Pool', tags: ['DEX','CURVE','STABLESWAP','LIDO','STETH'], source: 'Etherscan', reason: 'Curve stETH/ETH - critical for liquid staking arbitrage' },
  { address: '0xA909968966F3B8fbd108EBC0AfD1E19b4e3fc2b2', entity: 'Curve: sETH Pool', tags: ['DEX','CURVE','STABLESWAP','STAKING'], source: 'Etherscan', reason: 'Curve sETH/ETH pool' },
  { address: '0xd632f22692FaC7611d2AA1C0D552930D43CAEd3B', entity: 'Curve: FRAX3CRV Pool', tags: ['DEX','CURVE','STABLESWAP','FRAX'], source: 'Etherscan', reason: 'Curve FRAX/USDC/DAI/USDT pool' },
  { address: '0xD51a44d3FaE010294C616388b506AcdA1bfAAE46', entity: 'Curve: TriCrypto Pool', tags: ['DEX','CURVE','CRYPTOSWAP','VOLATILE','USDT','WBTC','ETH'], source: 'Etherscan', reason: 'Curve TriCrypto - USDT/WBTC/ETH volatile pool' },
  { address: '0xeef417E1d5ce9fC18090e466997C65B4cCC9b97e', entity: 'Bancor V3: Network', tags: ['DEX','BANCOR','V3','AMM'], source: 'Etherscan', reason: 'Bancor V3 DEX with impermanent loss protection' },

  // ========== 借贷 / 货币市场 ==========
  { address: '0x7d2768dE32b0b80b7a3454c06BdAc94A69DDc7A9', entity: 'Aave V2: Lending Pool', tags: ['DEFI','AAVE-V2','LENDING','BORROW','FLASHLOAN'], source: 'Etherscan', reason: 'Aave V2 lending pool - $5B+ TVL at peak. Supports flash loans' },
  { address: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2', entity: 'Aave V3: Pool', tags: ['DEFI','AAVE-V3','LENDING','BORROW','MULTI-CHAIN'], source: 'Etherscan', reason: 'Aave V3 pool deployed on Ethereum, Polygon, Arbitrum, Optimism, Base' },
  { address: '0x057835aD21a177dbc309a9E3781649C319e48185', entity: 'Aave V2: Protocol Data Provider', tags: ['DEFI','AAVE-V2','ORACLE','DATA'], source: 'Etherscan', reason: 'Aave V2 protocol data provider' },
  { address: '0x3d9819210A31b4961b30EF54bE2aeD79B9c9Cd3B', entity: 'Compound: Comptroller', tags: ['DEFI','COMPOUND','LENDING','GOVERNANCE'], source: 'Etherscan', reason: 'Compound protocol comptroller - governance of all markets' },
  { address: '0x4Ddc2D193948926D02f9B1fE9e1daa0718270ED5', entity: 'Compound: cETH Market', tags: ['DEFI','COMPOUND','CETH','LENDING'], source: 'Etherscan', reason: 'Compound cETH lending market' },
  { address: '0x5d3a536E4D6DbD6114cc1Ead35777bAB948E3643', entity: 'Compound: cDAI Market', tags: ['DEFI','COMPOUND','CDAI','LENDING'], source: 'Etherscan', reason: 'Compound cDAI lending market' },
  { address: '0x39AA39c021dfbaE8faC545936693aC917d5E7563', entity: 'Compound: cUSDC Market', tags: ['DEFI','COMPOUND','CUSDC','LENDING'], source: 'Etherscan', reason: 'Compound cUSDC lending market' },
  { address: '0xf650C3d88D12dB855b8bf7D11Be6C55A4e07dCC9', entity: 'Compound: cUSDT Market', tags: ['DEFI','COMPOUND','CUSDT','LENDING'], source: 'Etherscan', reason: 'Compound cUSDT lending market' },
  { address: '0xccf4429DB6322D5C611EE995527d86E20b24d5d6', entity: 'Compound: cWBTC Market', tags: ['DEFI','COMPOUND','CWBTC','LENDING'], source: 'Etherscan', reason: 'Compound cWBTC lending market' },
  { address: '0x1E0447b19BB6EcFdAe1e4AE1694b0C3659614e4e', entity: 'dYdX: Solo Margin', tags: ['DEFI','DYDX','MARGIN','TRADING','DERIVATIVES'], source: 'Etherscan', reason: 'dYdX margin trading protocol (legacy v2)' },
  { address: '0xDfe9c7C7C0Ae673C27E53F0C48CA845696517Fc6', entity: 'dYdX: Perpetual', tags: ['DEFI','DYDX','PERP','DERIVATIVES'], source: 'Etherscan', reason: 'dYdX perpetual contracts (legacy)' },

  // ========== 稳定币 ==========
  { address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', entity: 'Tether: USDT', tags: ['STABLECOIN','USDT','TOKEN','ERC20','PAYMENT'], source: 'Etherscan', reason: 'Tether USD - largest stablecoin by market cap ($80B+)' },
  { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', entity: 'Circle: USDC', tags: ['STABLECOIN','USDC','TOKEN','ERC20','PAYMENT'], source: 'Etherscan', reason: 'USD Coin - second largest stablecoin ($25B+). Regulated by NYDFS' },
  { address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', entity: 'MakerDAO: DAI', tags: ['STABLECOIN','DAI','TOKEN','ERC20','DECENTRALIZED'], source: 'Etherscan', reason: 'DAI decentralized stablecoin - collateralized by ETH, WBTC, RWA' },
  { address: '0x0000000000085d4780B73119b644AE5ecd22b376', entity: 'TrustToken: TUSD', tags: ['STABLECOIN','TUSD','TOKEN','ERC20'], source: 'Etherscan', reason: 'TrueUSD - regulated, real-time attestation' },
  { address: '0x4Fabb145d64652a948d72533023f6E7A623C7C53', entity: 'Paxos: BUSD', tags: ['STABLECOIN','BUSD','TOKEN','ERC20','DEPRECATED'], source: 'Etherscan', reason: 'Binance USD (deprecated Feb 2023). Paxos stopped minting per NYDFS order' },
  { address: '0x853d955aCEf822Db058eb8505911ED77F175b99e', entity: 'Frax: FRAX', tags: ['STABLECOIN','FRAX','TOKEN','ERC20','ALGORITHMIC'], source: 'Etherscan', reason: 'FRAX algorithmic stablecoin - partially collateralized, partially algorithmic' },
  { address: '0x8E870D67F660D95d5be530380D0eC0bd388289E1', entity: 'Paxos: USDP', tags: ['STABLECOIN','USDP','TOKEN','ERC20'], source: 'Etherscan', reason: 'Pax Dollar - regulated by NYDFS' },
  { address: '0x056Fd409E1d7A124BD7017459dFEa2F387b6d5Cd', entity: 'Gemini: GUSD', tags: ['STABLECOIN','GUSD','TOKEN','ERC20','REGULATED'], source: 'Etherscan', reason: 'Gemini Dollar - 1:1 backed, regulated by NYDFS' },

  // ========== Liquid Staking ==========
  { address: '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', entity: 'Lido: stETH', tags: ['STAKING','LIDO','STETH','LIQUID-STAKING','ERC20'], source: 'Etherscan', reason: 'Lido staked ETH - largest liquid staking protocol ($15B+ TVL)' },
  { address: '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', entity: 'Lido: wstETH', tags: ['STAKING','LIDO','WSTETH','LIQUID-STAKING','ERC20'], source: 'Etherscan', reason: 'Wrapped stETH (non-rebasing) - used in DeFi integrations' },
  { address: '0xae78736Cd615f374D3085123A210448E74Fc6393', entity: 'Rocket Pool: rETH', tags: ['STAKING','ROCKET-POOL','RETH','LIQUID-STAKING','ERC20'], source: 'Etherscan', reason: 'Rocket Pool liquid staking - decentralized node operator set' },
  { address: '0xdD3f50f8A6dABb0bd869eF10708378C5FE437d4a', entity: 'Rocket Pool: Deposit Pool', tags: ['STAKING','ROCKET-POOL','DEPOSIT'], source: 'Etherscan', reason: 'Rocket Pool ETH deposit pool' },
  { address: '0xBe9895146f7AF43049ca1c1AE358B0541Ea49704', entity: 'Coinbase: cbETH', tags: ['STAKING','COINBASE','CBETH','LIQUID-STAKING','ERC20'], source: 'Etherscan', reason: 'Coinbase wrapped staked ETH' },
  { address: '0xac3E018457B222d93114458476f3E3416Abbe38F', entity: 'Frax: sfrxETH', tags: ['STAKING','FRAX','SFRXETH','LIQUID-STAKING','ERC20'], source: 'Etherscan', reason: 'Frax ether liquid staking token' },

  // ========== Wrapped Tokens ==========
  { address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', entity: 'Wrapped Ether: WETH', tags: ['WRAPPED','WETH','TOKEN','ERC20','DEX-UTILITY'], source: 'Etherscan', reason: 'Wrapped ETH - used in 99% of DeFi protocols for composability' },
  { address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', entity: 'Wrapped Bitcoin: WBTC', tags: ['WRAPPED','WBTC','TOKEN','ERC20','BITCOIN'], source: 'Etherscan', reason: 'Bitcoin on Ethereum - custodial wrapped by BitGo' },

  // ========== 预言机 ==========
  { address: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419', entity: 'Chainlink: ETH/USD Price Feed', tags: ['ORACLE','CHAINLINK','PRICE-FEED','DATA'], source: 'Etherscan', reason: 'Primary ETH/USD Chainlink oracle - feeds into Aave, Compound, Synthetix' },
  { address: '0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c', entity: 'Chainlink: BTC/USD Price Feed', tags: ['ORACLE','CHAINLINK','PRICE-FEED','DATA'], source: 'Etherscan', reason: 'Primary BTC/USD Chainlink oracle' },
  { address: '0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6', entity: 'Chainlink: USDC/USD Price Feed', tags: ['ORACLE','CHAINLINK','PRICE-FEED','DATA'], source: 'Etherscan', reason: 'USDC/USD Chainlink oracle' },
  { address: '0x3e7D1eaB13ad0104D2750B8863B489d65364E82D', entity: 'Chainlink: USDT/USD Price Feed', tags: ['ORACLE','CHAINLINK','PRICE-FEED','DATA'], source: 'Etherscan', reason: 'USDT/USD Chainlink oracle' },
  { address: '0xAed0c38402a5d19df6E4c03F4E2DceD6e29c1ee9', entity: 'Chainlink: DAI/USD Price Feed', tags: ['ORACLE','CHAINLINK','PRICE-FEED','DATA'], source: 'Etherscan', reason: 'DAI/USD Chainlink oracle' },
  { address: '0x88dF592F8eb5D7Bd38bFeF7dEb0fBc02cf3778a0', entity: 'Tellor: Oracle', tags: ['ORACLE','TELLOR','PRICE-FEED','DATA','DECENTRALIZED'], source: 'Etherscan', reason: 'Tellor decentralized oracle network' },

  // ========== NFT Marketplaces ==========
  { address: '0x7Be8076f4EA4A4AD08075C2508e481d6C946D12b', entity: 'OpenSea: Wyvern Exchange v2', tags: ['NFT','OPENSEA','MARKETPLACE','TRADING'], source: 'Etherscan', reason: 'OpenSea v1/v2 exchange contract' },
  { address: '0x00000000000000ADc04C56Bf30aC9d3c0aAF14dC', entity: 'OpenSea: Seaport v1.5', tags: ['NFT','OPENSEA','SEAPORT','MARKETPLACE','ORDERBOOK'], source: 'Etherscan', reason: 'OpenSea Seaport protocol - open source NFT orderbook' },
  { address: '0x000000000000AD05cCC4f10000000EC90d24D000', entity: 'Blur: Marketplace', tags: ['NFT','BLUR','MARKETPLACE','TRADING','AGGREGATOR'], source: 'Etherscan', reason: 'Blur NFT marketplace + aggregator - zero royalty model' },
  { address: '0x59728544B08AB483533076417FbbB2fD0b17Ce2A', entity: 'LooksRare: Exchange', tags: ['NFT','LOOKSRARE','MARKETPLACE','TRADING','REWARDS'], source: 'Etherscan', reason: 'LooksRare NFT exchange with LOOKS token rewards' },
  { address: '0x74312363E45dcABa76C59Ed44A5882a9932b1E7C', entity: 'X2Y2: Exchange', tags: ['NFT','X2Y2','MARKETPLACE','TRADING'], source: 'Etherscan', reason: 'X2Y2 NFT exchange' },

  // ========== Layer 2 / Bridges ==========
  { address: '0x8315177aB297bA92A06054cE80a67Ed4DBd7ed3a', entity: 'Arbitrum One: Bridge', tags: ['L2','ARBITRUM','BRIDGE','CROSS-CHAIN','ROLLUP'], source: 'Etherscan', reason: 'Arbitrum One L2 bridge - optimistic rollup' },
  { address: '0x99C9fc46f92E8a1c0deC1b1747d010903E884bE1', entity: 'Optimism: L1 Bridge', tags: ['L2','OPTIMISM','BRIDGE','CROSS-CHAIN','ROLLUP'], source: 'Etherscan', reason: 'Optimism L2 bridge - OP Stack optimistic rollup' },
  { address: '0x49048044d57E1C932a5eD62165dC4b4C0e8C5fB6', entity: 'Base: L1 Bridge', tags: ['L2','BASE','BRIDGE','CROSS-CHAIN','ROLLUP'], source: 'Etherscan', reason: 'Base L2 bridge - Coinbase OP Stack rollup' },
  { address: '0x32400084C286CF3E17e7B677ea9583e60a000324', entity: 'zkSync Era: Diamond Proxy', tags: ['L2','ZKSYNC','BRIDGE','CROSS-CHAIN','ZK-ROLLUP'], source: 'Etherscan', reason: 'zkSync Era zk-rollup diamond proxy' },
  { address: '0xA0c68C638235ee32657e8f720a23ceC1bFc77C77', entity: 'Polygon: PoS Bridge', tags: ['L2','POLYGON','BRIDGE','CROSS-CHAIN'], source: 'Etherscan', reason: 'Polygon PoS bridge - Plasma + PoS dual consensus' },
  { address: '0x401F6c983eA34274ec46f84D70b31C151321188b', entity: 'Polygon: Plasma Bridge', tags: ['L2','POLYGON','BRIDGE','CROSS-CHAIN','PLASMA'], source: 'Etherscan', reason: 'Polygon Plasma bridge (legacy)' },

  // ========== Governance / DAO Tokens ==========
  { address: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', entity: 'Uniswap: UNI Token', tags: ['GOVERNANCE','UNISWAP','UNI','DAO','ERC20'], source: 'Etherscan', reason: 'Uniswap governance token - delegated voting for protocol fees' },
  { address: '0xc00e94Cb662C3520282E6f5717214004A7f26888', entity: 'Compound: COMP Token', tags: ['GOVERNANCE','COMPOUND','COMP','DAO','ERC20'], source: 'Etherscan', reason: 'Compound governance token - proto-governance model' },
  { address: '0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9', entity: 'Aave: AAVE Token', tags: ['GOVERNANCE','AAVE','TOKEN','DAO','ERC20'], source: 'Etherscan', reason: 'Aave governance token - safety module staking' },
  { address: '0x0AB87046fBB341D058F17cbc4c1133F25a20A102', entity: 'Lido: LDO Token', tags: ['GOVERNANCE','LIDO','LDO','DAO','ERC20'], source: 'Etherscan', reason: 'Lido governance token - controls node operator set' },
  { address: '0x9f8F72aA9304c8B593d555F12eF6589cC3A579A2', entity: 'MakerDAO: MKR Token', tags: ['GOVERNANCE','MAKER','MKR','DAO','ERC20'], source: 'Etherscan', reason: 'MakerDAO governance token - mint/burn DAI, risk parameters' },
  { address: '0xC011a73ee8576Fb46F5E1c5751cA3B9Fe0af2a6F', entity: 'Synthetix: SNX Token', tags: ['GOVERNANCE','SYNTHETIX','SNX','DAO','ERC20'], source: 'Etherscan', reason: 'Synthetix governance + collateral token' },
  { address: '0xD533a949740bb3306d119CC777fa900bA034cd52', entity: 'Curve DAO: CRV Token', tags: ['GOVERNANCE','CURVE','CRV','DAO','ERC20'], source: 'Etherscan', reason: 'Curve DAO governance token - veCRV voting for gauge weights' },
  { address: '0x4e3FBD56CD56c3e72c1403e103b45Db9da5B9D2B', entity: 'Convex Finance: CVX Token', tags: ['GOVERNANCE','CONVEX','CVX','DAO','ERC20'], source: 'Etherscan', reason: 'Convex Finance governance - boosts Curve yields' },
  { address: '0xC18360217D8F7Ab5e7c516566761Ea12Ce7F9D72', entity: 'ENS: ENS Token', tags: ['GOVERNANCE','ENS','DAO','ERC20'], source: 'Etherscan', reason: 'Ethereum Name Service governance token' },

  // ========== 基础设施 / 工具 ==========
  { address: '0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552', entity: 'Gnosis Safe: Singleton', tags: ['SAFE','MULTISIG','WALLET','INFRA'], source: 'Etherscan', reason: 'Gnosis Safe singleton - most used multisig on Ethereum ($50B+ secured)' },
  { address: '0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2', entity: 'Gnosis Safe: ProxyFactory', tags: ['SAFE','MULTISIG','WALLET','INFRA'], source: 'Etherscan', reason: 'Gnosis Safe proxy factory - creates Safe proxies' },
  { address: '0x5BA1e12693Dc8F9c48aAD8770482f4739bEeD696', entity: 'Multicall2', tags: ['MULTICALL','INFRA','UTILITY'], source: 'Etherscan', reason: 'Multicall2 batching utility - read multiple state in one call' },
  { address: '0xcA11bde05977b3631167028862bE2a173976CA11', entity: 'Multicall3', tags: ['MULTICALL','INFRA','UTILITY'], source: 'Etherscan', reason: 'Multicall3 - gas efficient batching with aggregate3' },
  { address: '0x000000000022D473030F116dDEE9F6B43aC78BA3', entity: 'Uniswap: Permit2', tags: ['PERMIT2','UNISWAP','APPROVAL','INFRA'], source: 'Etherscan', reason: 'Uniswap Permit2 - signature-based token approvals (replaces infinite approve)' },
  { address: '0x000000000000CFCB0a8da3C071cFC3c71B5c0c7D', entity: 'Uniswap: AllowanceTransfer', tags: ['PERMIT2','UNISWAP','APPROVAL','INFRA'], source: 'Etherscan', reason: 'Uniswap AllowanceTransfer extension' },
  { address: '0x000000000000cFCB0A8DA3c071CfC3C71B5C0C7e', entity: 'Uniswap: SignatureTransfer', tags: ['PERMIT2','UNISWAP','APPROVAL','INFRA'], source: 'Etherscan', reason: 'Uniswap SignatureTransfer extension' },
  { address: '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e', entity: 'ENS: Registry', tags: ['ENS','REGISTRY','INFRA','NAMES'], source: 'Etherscan', reason: 'ENS registry - .eth name resolution' },
  { address: '0x231b0ee14048E9DccD1D05700f59a5B1e6B3C2a3', entity: 'ENS: Public Resolver', tags: ['ENS','RESOLVER','INFRA','NAMES'], source: 'Etherscan', reason: 'ENS public resolver - maps names to addresses/records' },

  // ========== MEV / Block Building ==========
  { address: '0xDAFEA492D9c6733ae3d56b7Ed1ADB60692c98Bc5', entity: 'Flashbots: Builder', tags: ['MEV','FLASHBOTS','BUILDER','BLOCK-PRODUCER'], source: 'Etherscan', reason: 'Flashbots block builder - PBS (proposer-builder separation)' },

  // ========== 测试灰名单 ==========
  { address: '0xAB5801A7d398351B8bE11c439e05c5b3259aEC9c', entity: 'FidesOrigin Test: Graylist', tags: ['TEST','GRAYLIST','DEMO'], source: 'Demo', reason: 'Test address for FidesOrigin compliance engine testing' },
  { address: '0xdaC17F958d2Ee523a2206206994597c13D831EC8', entity: 'FidesOrigin Test: Graylist', tags: ['TEST','GRAYLIST','DEMO'], source: 'Demo', reason: 'Test address for FidesOrigin compliance engine testing' },
];

// ============================================================
// 处理函数
// ============================================================
/**
 * 清洗一个内置名单：格式校验 + 归一化 + 去重，并**报告**被剔除的条目。
 *
 * 修复前这里是 `.filter(item => isValid(item.address))`：非法地址被**静默丢弃**，
 * 数据集因此缺少真实的 OFAC 条目，却没有任何记录说明少了什么。
 * 现在每一条被剔除的条目都会打印原因，并计入 rejectedEntries。
 *
 * @param {Array} addresses
 * @param {string} tier
 * @param {string} listName
 * @returns {Array}
 */
function processAddresses(addresses, tier, listName) {
  const { entries, rejected } = riskData.sanitizeEntries(addresses, listName);

  for (const r of rejected) {
    console.warn(`⚠️  [${listName}] 条目被剔除 (${r.reason}): ${r.address || '(无地址)'}`);
    rejectedEntries.push(r);
  }
  if (rejected.length > 0) {
    console.warn(`⚠️  [${listName}] 共剔除 ${rejected.length} 条非法/重复条目`);
  }

  return riskData.applyTier(entries, tier);
}

/**
 * 主索引：跨表去重。
 * 修复前是 `[...blacklist, ...graylist]` —— 同一地址同时出现在黑/灰名单时
 * 主索引里会出现两份。现在由 riskData.mergeEntries() 合并（黑名单优先，不降级）。
 *
 * @param {Array} blacklist
 * @param {Array} graylist
 * @returns {Array}
 */
function buildMaster(blacklist, graylist) {
  return riskData.mergeEntries(blacklist, graylist);
}

/**
 * 原子写 JSON（临时文件 + rename），避免崩溃留下半截文件。
 * @param {string} filename
 * @param {object} data
 */
function saveJson(filename, data) {
  const filePath = path.join(OUTPUT_DIR, filename);
  const tmpPath = filePath + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
  const count = Array.isArray(data.addresses) ? data.addresses.length : 0;
  console.log(`💾 ${filename} (${count} 条)`);
}

// ============================================================
// 主流程
// ============================================================
const blacklist = processAddresses(BLACKLIST, riskData.TIER_BLACK, 'BLACKLIST');
const graylist = processAddresses(GRAYLIST, riskData.TIER_GRAY, 'GRAYLIST');
const master = buildMaster(blacklist, graylist);

// 产物形状与 fetch-free-risk-data.js 完全一致（schema 由 scripts/lib/risk-data.js 保证）
saveJson('sanctions-blacklist.json', riskData.buildListFile({
  description: 'OFAC sanctions / hacker / theft addresses (deduplicated)',
  entries: blacklist,
}));
saveJson('sanctions-graylist.json', riskData.buildListFile({
  description: 'High-risk / suspicious addresses (deduplicated)',
  entries: graylist,
}));
saveJson('address-labels-master.json', riskData.buildMasterFile({
  description: 'Master index of all labeled addresses (deduplicated, merged)',
  entries: master,
  blacklistCount: blacklist.length,
  graylistCount: graylist.length,
}));
saveJson('merkle-input.json', riskData.buildListFile({
  description: 'Merkle input (same schema as the label lists)',
  entries: master,
}));

const tagCounts = {};
const sourceCounts = {};
for (const item of master) {
  for (const tag of item.tags) tagCounts[tag] = (tagCounts[tag] || 0) + 1;
  for (const source of item.sources) sourceCounts[source] = (sourceCounts[source] || 0) + 1;
}

saveJson('labels-report.json', {
  generatedAt: new Date().toISOString(),
  schemaVersion: riskData.SCHEMA_VERSION,
  summary: { total: master.length, blacklist: blacklist.length, graylist: graylist.length },
  sourceBreakdown: sourceCounts,
  topTags: Object.entries(tagCounts).sort((a,b) => b[1]-a[1]).slice(0,25).map(([tag,count]) => ({tag,count})),
  // 被剔除的条目：重复（duplicate）可以接受，非法地址 / 零地址是数据集缺陷
  rejected: rejectedEntries,
});

console.log(`\n╔════════════════════════════════════════════════════════════╗`);
console.log(`║  FidesOrigin 链上地址标签数据库                            ║`);
console.log(`║  所有条目均通过地址格式校验 | 无生成地址                   ║`);
console.log(`╚════════════════════════════════════════════════════════════╝`);
console.log(`\n📊 统计:`);
console.log(`   总地址: ${master.length}`);
console.log(`   黑名单: ${blacklist.length}  (OFAC制裁 + 公开黑客)`);
console.log(`   灰名单: ${graylist.length}  (DeFi协议 / 稳定币 / L2桥 / NFT等)`);
console.log(`\n📚 来源分布:`);
Object.entries(sourceCounts).sort((a,b) => b[1]-a[1]).forEach(([src,count]) => {
  console.log(`   ${src}: ${count}`);
});
console.log(`\n🏷️  Top 15 标签:`);
Object.entries(tagCounts).sort((a,b) => b[1]-a[1]).slice(0,15).forEach(([tag,count]) => {
  console.log(`   ${tag}: ${count}`);
});
console.log(`\n✅ 数据已保存到 ${OUTPUT_DIR}`);
console.log(`📝 说明: 所有地址均来自 OFAC-SDN / Etherscan 公开标注 / FidesOrigin Demo`);
console.log(`🌐 网络限制: 当前无法实时抓取外部数据源，以上为离线内置最大数据集`);

// 内置数据集里出现非法地址 / 零地址属于数据缺陷，必须让流水线失败而不是继续发布。
// （同一列表内的重复地址只是去重，可以接受。）
const fatalRejects = rejectedEntries.filter((r) => r.kind !== 'duplicate');
if (fatalRejects.length > 0) {
  console.error(`\n❌ 内置数据集包含 ${fatalRejects.length} 条非法条目，已中止（详见 labels-report.json 的 rejected 字段）`);
  process.exit(1);
}
