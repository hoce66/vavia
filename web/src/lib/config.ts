export const CONTRACT_ID = 'CAE2TVROC6A5XT7AN3DFTMYZYUSMRIX2W74NLYACPM4WGTSO4EWQXE6T';
export const explorerTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerContract = `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`;
export const shortAddress = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);
