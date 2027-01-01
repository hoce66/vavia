import { Note, PageHead } from '../components/ui';

type Section = [string, string];

function InfoLinks() {
  return (
    <div className="btn-row" aria-label="Vavia information pages">
      <a className="btn" href="#/docs">Docs</a>
      <a className="btn" href="#/qna">Q&amp;A</a>
      <a className="btn" href="#/terms">Terms</a>
      <a className="btn" href="#/how">How it works</a>
    </div>
  );
}

function NumberedSections({ sections }: { sections: Section[] }) {
  return (
    <div className="steps">
      {sections.map(([title, body], index) => (
        <div className="step" key={title}>
          <span className="step-n">{index + 1}</span>
          <div>
            <h3>{title}</h3>
            <p className="muted">{body}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

const docsSections: Section[] = [
  ['What Vavia is', 'Vavia is a group preorder tool for creators, communities, small brands, indie authors, bands, classes, and co-ops. A seller opens one campaign for a real product, shares the link with their own audience, and buyers lock payment in a Stellar contract instead of sending it to a personal account. Vavia is not a marketplace, so there is no public catalog, ranking, cross-seller cart, or promise to find buyers. It is not a token presale either.'],
  ['The promise in one line', 'Preorder together, or get 100% back. If the minimum target is missed, each buyer can claim back 100% of the product money plus shipping locked, and Vavia charges no fee. The small Stellar network fee is not refunded. If the target is reached, money is released in stages: production first, then the remainder after delivery is confirmed or the review window ends.'],
  ['How a seller starts', 'Connect a Stellar wallet, open Create, add the product name, description, up to three photos, variants, stock, and a price for each variant. Set the minimum and maximum units, the order deadline, and one flat shipping price if the product is physical. Shipping can be switched off for digital goods. Review everything before publishing, because price, targets, deadline, fee, and destination wallets cannot be changed after the first buyer joins.'],
  ['How a buyer joins', 'Open the campaign link from the creator. Check the creator, product, variant, flat shipping, total, deadline, and refund rule. Add sizes and colors to one cart, press Check campaign, read the creator warning, confirm, then sign with your wallet. Your payment locks in the contract. After a successful lock, Vavia shows a shareable preorder ticket and keeps the order in My orders.'],
  ['Targets, stock, and variants', 'Each campaign has a minimum target and a maximum cap. Variants can have different prices and stock, for example clothing sizes or paperback and hardcover editions. A variant that reaches its stock limit cannot be ordered again. Progress shows units, buyers, locked funds, and how close the campaign is to its minimum. The minimum counts units and product money only; shipping never helps meet it.'],
  ['If the minimum is missed', 'The campaign fails and refunds open. Every buyer signs their own claim and receives 100% of the product money plus shipping locked. Vavia takes no fee from a failed campaign. The buyer still pays the small Stellar network fee for the claim transaction, because that fee goes to the network, not to Vavia, and network fees are not refunded.'],
  ['If the minimum is reached', 'Production can begin. The production share is released first so the seller or supplier can make the product. The rest stays locked while production and delivery happen. The usual split shown in Vavia is 60% for production and 40% held back, within the contract limits. Vavia charges 2% on a successful campaign, paid from the seller side. Buyers do not pay a hidden Vavia fee on top of the listed total.'],
  ['Shipping and tracking', 'The seller sets one flat shipping price for the campaign, or switches shipping off. One cart order can mix sizes and colors, and shipping is charged once for that order. The buyer sees shipping in the total before signing, with no zone to choose and no surprise charge later. After shipment, the seller enters the carrier, tracking number, and optional tracking link. Each buyer sees only their own tracking details. Vavia does not integrate with carriers, so the seller is still responsible for choosing and paying the carrier correctly.'],
  ['Addresses and privacy', 'Money, targets, deadlines, and campaign progress are public on Stellar. Names, postal addresses, phone numbers, pickup codes, and tracking numbers are not put on-chain. A delivery address is encrypted in the buyer browser for the seller, and the server stores ciphertext it cannot read. A pickup code can be used instead of a home address. Private data is deleted after delivery and the dispute window, or after a dispute is resolved. Only anonymous aggregate proof can remain.'],
  ['Creator identity and impersonation', 'A campaign page alone does not prove that a famous creator runs it. Before joining, trust the creator, know them outside Vavia, or check that the campaign appears in their official post or bio. X and YouTube verification are designed to support a Vavia verified badge after official account control and an official campaign link are confirmed. Google and Discord are identity and support links only. Social accounts never control funds. Until a provider is switched on, its button honestly says not live yet.'],
  ['Comments, profiles, and live stream', 'Buyers can ask questions in campaign comments and reply to each other. Creator profiles show public campaign history and identity status without exposing buyer data. Sellers can place the live stream card in OBS as a browser source, resize it there, and stream to YouTube Live, Twitch, or similar platforms. The overlay shows progress, a QR code, campaign chat, and the courier mascot.'],
  ['Disputes and the referee', 'If delivery goes wrong, a dispute can freeze the money that is still locked. The referee named for the campaign decides how that remainder is split. Production money that has already been released cannot be pulled back by the contract. That limit is why release is staged and why buyers should check the creator before joining.'],
  ['Wallet and account safety', 'Your Stellar wallet is your Vavia account and the only thing that signs money actions. Vavia never asks for a seed phrase or private key. Check the network, campaign, variant, quantity, and total in the wallet before signing. Social login can help with identity and support, but it cannot join, refund, release, or move money.'],
  ['Current limits', 'Vavia is on Stellar Testnet, so testnet assets have no monetary value and this is not mainnet-ready. There has been no external audit yet. Flat shipping is locked in the contract once per buyer and included in the amount signed. OAuth providers that say not live yet are not configured. A badge means identity was checked, not that delivery is guaranteed.'],
];

const termsSections: Section[] = [
  ['Testnet service', 'Vavia is currently a Stellar Testnet product for group preorders. Testnet assets have no monetary value. Do not send real money or treat a testnet campaign as a real purchase. Features, fees, and availability can change while Vavia is being tested.'],
  ['Vavia provides tools, creators run campaigns', 'Vavia provides the contract, campaign pages, dashboard, and related tools. Vavia does not run a creator campaign and does not guarantee the creator, product, quality, production, shipping, delivery date, or promises made outside Vavia. A campaign page is not an endorsement. Join only if you trust the creator, know them outside the platform, or have checked their official post, bio, and public track record.'],
  ['Seller responsibilities', 'The seller must describe the product honestly, use photos and names they have the right to use, set accurate variant prices and stock, set a realistic minimum, maximum, deadline, and flat shipping price, and deliver what was promised. A seller must not impersonate another person or brand, hide material limits, or promise refunds and delivery terms that conflict with the campaign page.'],
  ['Buyer responsibilities', 'The buyer must check the creator, campaign link, product, variant, quantity, shipping, total, deadline, and refund rule before signing. The buyer is responsible for keeping their wallet and seed phrase safe. Vavia cannot recover a lost wallet, reverse a signed transaction, or move funds from a buyer wallet.'],
  ['Locked campaign terms', 'Price, variants, stock, minimum, maximum, deadline, production share, fee, and destination wallets are fixed for buyers once the campaign terms lock. A seller cannot quietly change the deal after people join. If a material mistake is found before release, the safe route is to stop, refund what is still locked where the contract allows it, and start a corrected campaign.'],
  ['Fees and refunds', 'Vavia charges 2% of a successful campaign, paid from the seller side. If the minimum target fails, Vavia charges no fee and buyers can claim back 100% of product money plus shipping locked. Each buyer signs their own refund claim and pays the small Stellar network fee for that transaction. Network fees are not Vavia revenue.'],
  ['Staged release', 'When the minimum is reached, the production share can be released first. The remainder stays locked until the buyer confirms receipt, the review window expires without a dispute, or a dispute is resolved. Production money already released cannot be pulled back. Staged release reduces risk, but it does not remove creator or production risk.'],
  ['Shipping, address, and tracking', 'The seller sets one flat shipping price or switches shipping off for digital goods. The total shown before signing includes that flat shipping amount. The seller is responsible for carrier choice, postage, packaging, customs, and accurate tracking. Buyer addresses are private and encrypted for the seller. A buyer who gives a wrong address, refuses delivery, or misses a pickup may bear the resulting cost where the campaign terms and applicable law allow it.'],
  ['Disputes', 'A dispute can freeze funds that are still locked. The campaign referee decides how the locked remainder is split based on the campaign terms and evidence available. The referee cannot recover production funds that were already released. Support can help with tickets and status, but support cannot move contract funds or read private buyer addresses.'],
  ['Identity, badges, and impersonation', 'A verified badge, when available, means the connected official account and campaign link passed Vavia checks. It does not guarantee product quality or delivery. Using another creator name, photo, logo, or social handle to mislead buyers is prohibited. Vavia may hide, freeze before release, or remove access for campaigns that appear fraudulent or impersonating, subject to what the contract can still do with locked funds.'],
  ['Privacy and data deletion', 'Public campaign money and progress can be visible on Stellar. Private names, addresses, phone numbers, pickup codes, and tracking details must not be posted in public comments. Private delivery data is deleted after delivery and the dispute window, or after dispute resolution. Anonymous aggregate proof may remain to show that Vavia was used, without private buyer details.'],
  ['Prohibited use', 'Do not use Vavia for illegal goods, fraud, impersonation, money laundering, sanctions evasion, stolen payment instruments, or campaigns you have no right or realistic ability to fulfil. Do not attack the website, contract, backend, other users, or wallet signing flow. Security research must stay within an authorised scope and must not touch real user data.'],
  ['No guarantee and liability limit', 'Vavia is provided as a testnet tool without a guarantee that it will be uninterrupted, error-free, or fit for a particular campaign. To the extent allowed by law, Vavia is not liable for creator conduct, product defects, production failure, carrier loss, wallet loss, network fees, testnet asset loss, or promises made outside Vavia. Nothing in these terms removes liability that cannot legally be removed.'],
  ['Changes to these terms', 'These terms can be updated as Vavia moves from testnet toward a production service. The version shown on this page is the current public version. A campaign already joined should be judged by the campaign terms shown to the buyer at signing, plus the contract rules that govern locked funds.'],
];

const qna: Section[] = [
  ['What problem does Vavia solve?', 'Group preorders often run on trust: buyers send money to a seller account and hope production happens. Vavia locks the money in a Stellar contract. If the minimum fails, buyers claim their principal back. If it succeeds, the seller is paid in stages.'],
  ['Is Vavia a marketplace?', 'No. Sellers bring their own buyers through their own campaign link. Vavia does not provide a public catalog, ranking, cross-seller cart, or a promise to find customers.'],
  ['What does 100% back mean?', 'If the minimum target is missed, the buyer can claim back 100% of the product money plus shipping locked, and Vavia charges no fee. The small Stellar network fee to sign the refund claim is not refunded.'],
  ['What does Vavia charge?', '2% of a successful campaign, paid from the seller side. Failed campaigns have zero Vavia fee. Buyers should not see a hidden Vavia fee added to the listed total.'],
  ['Why is payment released in stages?', 'The seller needs production money before the product exists, but buyers should not release everything before delivery. Production is paid first, and the remainder stays locked until confirmation, review expiry, or dispute resolution.'],
  ['Can the seller change price or deadline later?', 'No. Price, variants, stock, targets, deadline, fee, and destination wallets lock for the campaign. A seller who made a material mistake should refund what is still locked where possible and start again.'],
  ['How does flat shipping work?', 'The seller sets one shipping price for everyone, or switches shipping off for digital goods. Mix sizes and colors in one cart order and flat shipping is charged once for that order, never per item. The buyer sees it in the total before signing. There is no shipping zone for the buyer to choose or manipulate.'],
  ['Who sees my address?', 'Only the seller fulfilling your order. The address is encrypted in your browser for that seller, and the server stores ciphertext it cannot read. Addresses and tracking numbers do not go on-chain or into the owner console.'],
  ['Can I use a pickup code instead?', 'Yes, where the campaign supports it. A pickup code avoids sharing a home address. Keep the code private until pickup, because anyone holding it may be able to claim the item.'],
  ['How do I know the creator is real?', 'Check that the campaign link appears in the creator official post or bio, and compare the official username carefully. A verified badge can help when identity providers are live, but it never guarantees delivery. If the name looks almost right, slow down.'],
  ['Why do social buttons say not live yet?', 'That provider has not been configured with its OAuth secret yet. The button is disabled honestly instead of pretending to work. Your wallet still controls money actions, and social accounts never sign for funds.'],
  ['What happens after I lock a preorder?', 'You receive a preorder ticket you can download or share, and the order appears in My orders. If delivery details are needed, you provide them through the private order flow. The seller later adds tracking for your order only.'],
  ['What if the seller disappears?', 'Money still locked can be disputed and decided by the campaign referee, or returned through timeout paths where available. Production money already released cannot be pulled back, which is why Vavia stages release and warns buyers to check the creator first.'],
  ['What if my item never arrives?', 'Open a dispute before the review window closes and keep your evidence: order details, tracking status, messages, and dates. The dispute freezes the locked remainder while the referee decides. Do not post your address or phone number in public comments.'],
  ['Can I cancel before the target is reached?', 'While the minimum is still unmet, cancellation paths can return your locked product money plus shipping where the contract stage allows it. After the target is reached and production begins, cancellation is no longer a simple undo.'],
  ['Can the overlay go on YouTube Live?', 'Yes. Add the live stream card to OBS as a browser source, resize it in OBS, then stream to YouTube Live, Twitch, or another platform. Use the transparent background when you want it over your scene.'],
  ['Does Vavia hold my money?', 'No. Buyer funds lock in the Stellar contract, not a Vavia wallet. The owner console is read-only public aggregate data and cannot move funds or read private buyer details.'],
  ['Is this real money?', 'Not yet. Vavia is on Stellar Testnet. Testnet assets have no monetary value, and the product still needs production hardening and external security review before mainnet.'],
];

export function Docs() {
  return (
    <section className="section dash-page">
      <PageHead eyebrow="Docs" title="Vavia, explained properly" sub="What it is, how money moves, what stays private, and where the limits are." />
      <div className="stats" aria-label="Vavia at a glance">
        <div className="stat"><span>If target fails</span><strong>100% back</strong></div>
        <div className="stat"><span>Release</span><strong>60 / 40 staged</strong></div>
        <div className="stat"><span>Successful fee</span><strong>2% seller-paid</strong></div>
        <div className="stat"><span>Network</span><strong>Stellar Testnet</strong></div>
      </div>
      <NumberedSections sections={docsSections} />
      <Note>Read the Terms before joining a campaign. The short version is simple: check the creator first, because released production money cannot be pulled back.</Note>
      <InfoLinks />
    </section>
  );
}

export function Terms() {
  return (
    <section className="section dash-page">
      <PageHead eyebrow="Terms" title="Terms of use" sub="Plain rules for a testnet group preorder tool. No fine print hiding the creator risk." />
      <NumberedSections sections={termsSections} />
      <Note>These terms describe the current testnet service. They are not a promise that a creator will deliver.</Note>
      <InfoLinks />
    </section>
  );
}

export function Qna() {
  return (
    <section className="section dash-page">
      <PageHead eyebrow="Q&A" title="Questions, answered" sub="The things buyers and sellers usually ask before the first preorder." />
      <div className="qna-grid">
        {qna.map(([question, answer], index) => (
          <details className="qna-item" key={question} open={index === 0}>
            <summary><span className="qna-number">{String(index + 1).padStart(2, '0')}</span><span>{question}</span><i aria-hidden="true">+</i></summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
      <Note>Still unsure about a campaign? Ask in its comments before locking, and check the creator official post or bio.</Note>
      <InfoLinks />
    </section>
  );
}
