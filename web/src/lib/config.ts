export const LEGACY_CONTRACT_ID = 'CD7IMYVQFPSHZHR3URCO6A6GPBB6DZRZA5VVKL6DJO4APVWCSLHMFOLA';
export const CONTRACT_ID = 'CBKE6DH5LCHIHCW7ZIORHEVDDTOFMIBINDAYP2YQPM4EV32G2Y4OCAJ6';
export const explorerTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerContract = `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`;
export const shortAddress = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);
