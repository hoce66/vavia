export const CONTRACT_ID = 'CBOCI2GLXU7HOAK4JBYYBSKCGDQBQEG4Z7L4NZM2HUMUVFG3QK756C2A';
export const explorerTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerContract = `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`;
export const shortAddress = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);
