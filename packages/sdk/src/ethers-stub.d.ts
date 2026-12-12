/**
 * Stub type declarations for ethers (minimal subset used by SDK)
 * This is a temporary measure for compile verification.
 * Production builds should install ethers: npm install ethers@^6.13.5
 *
 * [DEPRECATED — 审查单元 17 R9] 本文件应删除：ethers 已是真实依赖
 * （package.json dependencies: "ethers": "^6.0.0"，且 packages/sdk/node_modules/ethers
 * 已安装），而 tsconfig.json 的 include 覆盖 src 目录下全部文件，会把本文件纳入编译，
 * 其 `declare module "ethers"` 会遮蔽 node_modules 里的真实 ethers 类型，
 * 使 client.ts:2 的 `import { isAddress, getAddress } from "ethers"` 永远按
 * 本 stub 校验 —— 真实签名一旦变化不会报类型错误。
 *
 * 本轮未删除：本机安全策略拒绝删除命令。删除前请先跑
 * `npm run typecheck` 确认真实 ethers 类型可解析。
 */

declare module "ethers" {
  export function isAddress(address: string): boolean;
  export function getAddress(address: string): string;

  export class Contract {
    constructor(address: string, abi: any, runner: any);
    [method: string]: any;
    on(event: string, callback: (...args: any[]) => void): void;
    off(event: string, callback: (...args: any[]) => void): void;
    removeAllListeners(): void;
  }

  export class JsonRpcProvider implements Provider {
    constructor(url?: string);
    getCode(address: string): Promise<string>;
    getNetwork(): Promise<{ chainId: bigint }>;
  }

  export interface Provider {
    getCode(address: string): Promise<string>;
    getNetwork(): Promise<{ chainId: bigint }>;
  }

  export interface Signer {
    getAddress(): Promise<string>;
    signMessage(message: string): Promise<string>;
  }

  // [MEDIUM Fix #13] 删除重复的 decodeBytes32String 重载声明
  // 原来有两个重载（一个接受 string，一个接受 any），导致类型不明确
  export function encodeBytes32String(text: string): string;
  export function decodeBytes32String(bytes: string): string;
}
