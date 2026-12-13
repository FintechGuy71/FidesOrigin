// Public Sepolia records. The root and receipts are independent historical samples.
export const receipts = [
  { tx: "0x2a2c3fb5a0387b8660d3b75f486ed969922a04de4f05d8b4ee1e9fb5e49c4da4", block: "12322502" },
  { tx: "0xef1a73b5893282ab6c58c8ed5db16cc0025b8c5af8614b8eb7b7c5ceea1120cc", block: "12322503" },
  { tx: "0xed4a8bb44f31b0ed6544b92efa25b44c1c8668ee73a64b039b6cf95edc3ac108", block: "12322504" },
] as const;
export const rootUpdate = {
  tx: "0x02cafd11a48e9aac55f65a8937f18cd840b42af727e97997f29d7a9668e11b88",
  block: "12309982",
  root: "0x62c73f322bc0beff836f8bd62e2409ea05ed8911753b96cb82d0b5e54c700c53",
};
export const shortHash = (value: string) => value.slice(0, 6) + "…" + value.slice(-4);
export const receiptUrl = (tx: string) => "https://eth-sepolia.blockscout.com/tx/" + tx;
