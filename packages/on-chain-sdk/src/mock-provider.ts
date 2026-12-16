/**
 * 离线测试用的极简 mock provider。
 *
 * 只实现 eth_call / chainId / getBlock —— 足以让 ethers v6 的 Contract 走完
 * view 调用的解码路径，从而对 ABI 字段顺序 / 判定语义做真实回归测试。
 * 只在测试里使用，不会进入发布产物（tsup entry 仅 src/index.ts）。
 */
import { AbstractProvider, Network } from 'ethers';

export interface MockCall {
  to: string;
  data: string;
  blockTag: string;
}

export type MockHandler = (call: MockCall) => string | Promise<string>;

export class MockProvider extends AbstractProvider {
  readonly #chainId: bigint;
  readonly #handler: MockHandler;
  /** 已发出的调用（便于断言调用了哪个函数） */
  readonly calls: MockCall[] = [];

  constructor(chainId: bigint, handler: MockHandler, private readonly blockHash?: (tag: string) => string) {
    super(null as never);
    this.#chainId = chainId;
    this.#handler = handler;
  }

  async _detectNetwork(): Promise<Network> {
    // ethers v6: new Network(name, chainId, ensAddress?)
    return new Network('mock', this.#chainId);
  }

  async _perform(req: any): Promise<any> {
    switch (req.method) {
      case 'call': {
        const tx = req.transaction;
        const call: MockCall = { to: tx.to, data: tx.data, blockTag: req.blockTag };
        this.calls.push(call);
        return await this.#handler(call);
      }
      case 'getBlock':
        return {
          number: 1,
          hash: this.blockHash?.(req.blockTag) ?? '0x' + '11'.repeat(32),
          parentHash: '0x' + '00'.repeat(32),
          timestamp: 1_700_000_000,
          difficulty: 0,
          gasLimit: 30_000_000,
          gasUsed: 0,
          miner: '0x' + '00'.repeat(20),
          extraData: '0x',
          nonce: '0x0000000000000000',
          baseFeePerGas: 0,
          transactions: [],
        };
      default:
        throw new Error(`MockProvider: unsupported method ${req.method}`);
    }
  }
}
