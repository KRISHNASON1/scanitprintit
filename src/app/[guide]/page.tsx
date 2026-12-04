import DocumentLink from '@/components/DocumentLink';
import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import MarketingShell from '@/components/MarketingShell';
import PricingCards from '@/components/PricingCards';
import styles from '@/components/marketing.module.css';
import { BUSINESS_ADDRESS, DOWNLOAD_URL, SUPPORT_EMAIL, SUPPORT_PHONE, SUPPORT_WHATSAPP_URL, SITE_URL, pageMetadata } from '@/lib/marketing';

type Guide = { title: string; description: string; heading: string; kicker: string; sections: { id: string; title: string; content: ReactNode }[] };
const supportEmail = <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>;
const businessAddress = <address>Enclope Enterprises, {BUSINESS_ADDRESS}</address>;

const guides: Record<string, Guide> = {
  setup: {
    title: 'Windows Print Agent Setup Guide | ScanItPrintIt',
    description: 'Set up ScanItPrintIt on your Windows PC: check your printer, activate your shop, pair the agent and run your first QR print test.',
    heading: 'From your Windows PC to your first print.', kicker: 'Setup guide',
    sections: [
      { id: 'before-you-start', title: '1. Check your equipment', content: <><p>Use the Windows computer connected to your shop printer. Keep it powered on and connected to the internet while receiving orders. Install the printer manufacturer’s driver and print a Windows test page first.</p><p>The Windows agent does not require customers to install anything. They use a phone browser. Printer features such as colour and duplex depend on your actual hardware and driver.</p><DocumentLink href="/compatibility">Check printer and file compatibility →</DocumentLink></> },
      { id: 'activate', title: '2. Start a free trial', content: <><p>Download and open the Windows app. On the sign-in screen, choose <strong>Start free trial</strong>. Enter your shop name, mobile number, email and shop address, and optionally a UPI ID or bank account for future payouts. The app opens your shop dashboard and shows the time left.</p><p>Select your printer, scan your shop QR, upload a file and tap <strong>Print for free</strong>. No payment gateway or payment confirmation required.</p><div className={styles.actions}><a className={styles.button} href={DOWNLOAD_URL}>Get it from Microsoft Store</a></div></> },
      { id: 'install', title: '3. Connect your shop and printer', content: <><p>For an existing shop, sign in to the owner dashboard, generate a pairing code and enter it in the app. A new trial pairs this PC automatically.</p><p>Select your printer in the agent, wait for the print engine check, then use Print test page to confirm paper output.</p><div className={styles.actions}><a className={styles.button} href={DOWNLOAD_URL}>Get it from Microsoft Store</a><DocumentLink className={styles.buttonSecondary} href="/login">Open shop login</DocumentLink></div></> },
      { id: 'test', title: '4. Test the complete workflow', content: <><ol><li>Choose automatic printing or owner approval.</li><li>Display the shop QR and scan it with a phone.</li><li>Upload a small PDF and choose the print settings.</li><li>Tap <strong>Print for free</strong> on a trial. For a paid shop, review the price and complete checkout.</li><li>Approve the job if owner approval is enabled, then check the copies, colour, sides and legibility on paper.</li></ol><p>The shop is responsible for checking the physical output and handing it to the customer.</p></> },
      { id: 'troubleshooting', title: 'When a print needs attention', content: <div className={styles.tableWrap}><table><thead><tr><th>Problem</th><th>What to check</th></tr></thead><tbody><tr><td>Printer is missing</td><td>Install its Windows driver and confirm a Windows test page prints before selecting it in the agent.</td></tr><tr><td>Agent is offline</td><td>Check internet, whether the PC is awake, and whether the agent is running and paired.</td></tr><tr><td>Paid order is waiting</td><td>Check whether manual approval is enabled. For a payment mismatch, contact support with the order number; do not pay again without checking.</td></tr><tr><td>Some pages printed, then stopped</td><td>Check paper, toner, jams and the Windows queue. Count the printed pages before retrying to avoid duplicate copies.</td></tr><tr><td>Office conversion failed</td><td>Export the original document to PDF, remove password protection if you are authorized to do so, and retry the upload.</td></tr><tr><td>File expired</td><td>Contact the shop before starting another paid order. An expired file may need to be uploaded again.</td></tr></tbody></table></div> },
    ],
  },
  compatibility: {
    title: 'Printer & File Compatibility | ScanItPrintIt',
    description: 'Check Windows printer requirements, supported upload formats, file-size guidance and duplex limitations before your ScanItPrintIt trial.',
    heading: 'Check your printer before your first order.', kicker: 'Compatibility',
    sections: [
      { id:'printer-check',title:'Start with a working Windows printer',content:<><p>ScanItPrintIt sends print jobs through the Windows agent on your shop computer. The printer must already be installed and able to print a Windows test page. USB and network printers depend on their installed drivers.</p><ul><li>Check your exact printer model and Windows version during the trial.</li><li>Colour requires a colour-capable printer. Two-sided printing depends on the printer and driver; a setting on screen does not add hardware support.</li><li>The published monthly plan includes one printer and one Windows PC.</li><li>Physical printing requires Windows. The customer’s phone needs only a browser.</li></ul><div className={styles.notice}>We do not publish an “all printers supported” guarantee. A verified model-by-model compatibility list is not yet available. Test your actual setup before using it for customer orders.</div></> },
      { id:'file-formats',title:'Files and print settings',content:<><div className={styles.tableWrap}><table><thead><tr><th>Format</th><th>Guidance</th></tr></thead><tbody><tr><td>PDF</td><td>Recommended for preserving layout. Check page size, orientation and page count.</td></tr><tr><td>JPG, JPEG, PNG, WebP</td><td>Accepted by the upload screen. Check resolution and how the image fits on the paper.</td></tr><tr><td>DOC, DOCX, XLS, XLSX, PPT, PPTX</td><td>Require conversion to PDF. Fonts, spreadsheets and slide layouts can change. Export to PDF first when possible.</td></tr><tr><td>Password-protected files</td><td>May fail conversion or printing. Use an unlocked PDF only when you have permission.</td></tr></tbody></table></div><p>Each file can be up to 100 MB. If a file fails, use a smaller PDF or ask support.</p><p>Customers can choose copies, B&W or colour, and single or double sides. Confirm the actual output during setup, particularly for duplex and non-standard paper sizes.</p></> },
      { id:'test-checklist',title:'A useful compatibility test',content:<><ol><li>Print one PDF page in B&W using the Windows test printer.</li><li>Test two copies and check the page count.</li><li>If available, test colour and duplex separately.</li><li>Check a document with your usual fonts and paper size.</li><li>Pause before retrying any interrupted job; check what has already printed.</li></ol><p>Record the printer model, driver, Windows version and result. Send those details to support if the output does not match the order.</p><DocumentLink href="/setup">Continue to the installation guide →</DocumentLink></> },
    ],
  },
  pricing: {
    title:'Print Shop Software Pricing & Free Trial | ScanItPrintIt',
    description:'Try ScanItPrintIt free for 24 hours with 10 free prints. Plans: ₹300/month, ₹2,000/year or ₹5,000 lifetime. No GST charged on software plans.',
    heading:'Straightforward plans for your print counter.',kicker:'Pricing & billing',
    sections:[
      {id:'plans',title:'Choose how you pay for software',content:<><PricingCards /><p>No GST is charged on the listed software subscription prices. Annual billing is ₹2,000 paid upfront, not a ₹167 monthly instalment. The annual saving is ₹300 × 12 − ₹2,000 = ₹1,600.</p></>},
      {id:'free-trial',title:'24 hours free. 10 free prints.',content:<><p>Start your trial from the Windows app with your shop name, mobile number, email and shop address, and optionally a UPI ID or bank account for future payouts. The trial runs for 24 hours from activation and includes 10 free printed pages (each copy counts as a page). The app shows the time and prints left.</p><p>Scan your shop QR, upload your files and print for free to test your setup. No payment gateway or payment confirmation required. When the trial ends, new orders pause and you can finish existing print jobs. Contact us to activate a paid plan on the same shop.</p><a href={DOWNLOAD_URL}>Get it from Microsoft Store →</a></>},
      {id:'payments',title:'Software fees and customer payments are separate',content:<><p>Your software subscription covers ScanItPrintIt access. You set your shop’s printing rates. Online customer checkout uses Cashfree, and payment must be confirmed before a job is queued or sent for approval.</p><p>Confirm the payment-provider account, onboarding requirements, settlement destination, settlement schedule and any provider charges with support before activation. A software subscription is not a promise of instant bank settlement or fee-free payment processing.</p><p>If you accept cash, confirm the available counter-payment workflow during setup. Cash payment should not be assumed to release an online order automatically.</p></>},
      {id:'cancellations',title:'Plan changes and refunds',content:<><p>Contact support to change plans or discuss the next renewal. Shop plans are activated after payment is confirmed. <DocumentLink href="/refund-policy">Read the Refunds & Cancellations Policy</DocumentLink> for software payments and customer print orders.</p></>},
    ],
  },
  privacy: {
    title: 'Privacy Policy | ScanItPrintIt',
    description: 'How Enclope Enterprises handles uploaded documents, payment records, shop accounts and privacy requests.',
    heading: 'Privacy Policy', kicker: 'Privacy & file handling',
    sections: [
      {id:'operator',title:'Who handles your information',content:<><p>ScanItPrintIt is operated by Enclope Enterprises, a proprietorship in India. This policy applies to our website, QR print ordering and Windows print agent. Updated 26 November 2026.</p>{businessAddress}<p>For a privacy or deletion request, email {supportEmail}.</p></>},
      {id:'information',title:'Information we collect and why',content:<><p>To prepare and deliver a print order we process the files you upload, their original names, page counts, print settings, order amounts, timestamps and any customer name you provide. We use order and payment references to confirm payment, investigate print and billing issues, and reconcile refunds.</p><p>Trial onboarding asks for the shop name, mobile number and either a UPI ID or bank account for future shop payouts. We encrypt stored payout details and give access to authorized ScanItPrintIt admins. Shop accounts also use sign-in, pairing and printer information. Security and technical records such as device activity and limited request information help prevent abuse and diagnose failed jobs. We use the information you send to support to respond to your request.</p></>},
      {id:'processing',title:'Who receives the information',content:<><p>Cloudflare hosts the site and provides private file storage. Google Cloud processes files to prepare them for printing, including converting supported Office files to PDF. Neon hosts application records. Vercel storage can still process files from orders placed before the hosting move.</p><p>The selected shop’s Windows agent downloads a print-ready copy for fulfilment. Cashfree processes online checkout and returns transaction references and status to ScanItPrintIt. We store those references for order support and accounting. Cashfree handles card and UPI credentials under its own <a href="https://www.cashfree.com/privacypolicy/">privacy policy</a>. WhatsApp handles messages when you use our WhatsApp support link.</p></>},
      {id:'retention',title:'When we remove files and retain records',content:<><p>We expire download links and start deleting cloud files as soon as the agent reports a completed print. Scheduled cleanup retries failed deletions. Unfinished uploads expire after 24 hours. The Windows agent uses temporary local files. The shop manages its physical copies, Windows print queue and backups.</p><p>We keep the order, payment, refund, shop payout and account records needed for support, accounting, disputes, security and legal obligations. These records can remain after the print files expire.</p></>},
      {id:'choices',title:'Access, correction and deletion requests',content:<><p>Email {supportEmail} with the shop name, order or shop reference and approximate date. Tell us what you want to access, correct or delete. We may verify that the request relates to your data and explain which records we need to retain. Leave passwords, payment credentials and sensitive documents out of the message.</p><DocumentLink href="/contact">Contact support</DocumentLink></>},
    ],
  },
  terms: {
    title: 'Terms & Conditions | ScanItPrintIt',
    description: 'Terms for ordering prints at participating shops and using ScanItPrintIt shop software.',
    heading: 'Terms & Conditions', kicker: 'Website and service terms',
    sections: [
      {id:'operator',title:'Who operates ScanItPrintIt',content:<><p>Enclope Enterprises operates ScanItPrintIt for customers of participating print shops and for shops using our software. Updated 23 November 2026.</p>{businessAddress}<p>For order, account or billing questions, email {supportEmail} or visit <DocumentLink href="/contact">Contact & Support</DocumentLink>.</p></>},
      {id:'customer-orders',title:'Placing a print order',content:<><p>Scan the QR at the shop where you intend to collect the order. Upload files you have permission to print, then check the shop name, page count, settings and total in rupees before paying. The shop sets its printing rates. The checkout total shows applicable charges before payment.</p><p>Where online checkout is available, Cashfree processes your payment and provider confirmation releases the order to the shop’s queue or approval screen. The participating shop produces the prints and hands them over. See the <DocumentLink href="/fulfilment">Print Pickup & Plan Activation Policy</DocumentLink> for timing and collection.</p></>},
      {id:'shop-software',title:'Shop accounts and plans',content:<><p>Shops are responsible for their prices, printer setup, review of print output and handling any documents they receive. Shop owners should keep their account and pairing credentials private.</p><p>The free trial lasts 24 hours and includes 10 free prints. The software plans are ₹300 per month, ₹2,000 per year or a one-time ₹5,000 lifetime plan. The selected plan and payment terms are confirmed at purchase. These software fees are separate from the amounts customers pay for print orders. See <DocumentLink href="/pricing">Plans & Trial Details</DocumentLink>.</p></>},
      {id:'problems',title:'Order problems and cancellations',content:<><p>For a printing or payment issue, retain your order reference and contact us for help. The <DocumentLink href="/refund-policy">Refunds & Cancellations Policy</DocumentLink> explains how to request a resolution. Applicable consumer rights continue to apply.</p><p>Read the <DocumentLink href="/privacy">Privacy Policy</DocumentLink> to learn how we process documents and account records.</p></>},
    ],
  },
  'refund-policy': {
    title: 'Refunds & Cancellations | ScanItPrintIt',
    description: 'How to request a refund, cancellation or reprint for a customer print order or a ScanItPrintIt software plan.',
    heading: 'Refunds & Cancellations', kicker: 'Refund and cancellation policy',
    sections: [
      {id:'print-orders',title:'Print orders and reprints',content:<><p>If you need to cancel, contact the selected shop promptly with your order number. The shop may start printing shortly after payment is confirmed. If your paid order did not print or the output differs from your order, ask the shop owner to check the print and help you resolve it. If the shop cannot resolve it, select Report an issue on your order page or contact ScanItPrintIt. We’ll check the payment record and verify the issue with the shop to review a reprint or refund. Report duplicate customer charges to ScanItPrintIt with the order and payment references.</p></>},
      {id:'shop-plans',title:'Shop plan cancellations and billing problems',content:<><p>You can cancel future renewals at any time by contacting ScanItPrintIt. We refund duplicate charges, billing errors and payments for plans we could not activate. Include your shop name, plan and payment reference so we can verify the charge.</p></>},
      {id:'refund-method',title:'How an approved refund is issued',content:<><p>Enclope Enterprises initiates approved online refunds through the original payment channel to the original payment method. We’ll confirm the expected initiation timing when your refund is approved and share the reference when it is available. The time for a credit to appear depends on the payment provider and your bank.</p></>},
      {id:'support',title:'Request help with a payment',content:<><p>Email {supportEmail} or use <DocumentLink href="/contact">Contact & Support</DocumentLink>. Include your shop name, order or payment reference, amount and a short description. Keep card numbers, UPI PINs and documents out of the message.</p>{businessAddress}</>},
    ],
  },
  fulfilment: {
    title: 'Print Pickup & Plan Activation | ScanItPrintIt',
    description: 'Where to collect prints, when orders enter the queue and how ScanItPrintIt software plans are activated.',
    heading: 'Print Pickup & Plan Activation', kicker: 'Fulfilment policy',
    sections: [
      {id:'pickup',title:'Collect printed documents at the shop',content:<><p>Collect your prints in person at the shop shown on the order page. ScanItPrintIt’s QR order flow is for in-store pickup. Keep your order reference to show at the counter.</p><p>Trial print jobs go to the shop when submitted. Paid orders enter the print queue or await shop approval after payment is confirmed. Timing depends on shop hours, queue length, document size and printer availability. Check the order status and ask the shop when to collect. If your order is delayed or incomplete, see <DocumentLink href="/refund-policy">Refunds & Cancellations</DocumentLink>.</p></>},
      {id:'software',title:'Activate shop software online',content:<><p>Install the Windows app and start the 24-hour free trial from the sign-in screen. After you choose a paid plan, Enclope Enterprises verifies the payment and confirms activation for your shop. The software is delivered digitally through your existing shop account. Contact support if access does not appear after confirmation.</p><DocumentLink href="/contact">Contact activation support</DocumentLink></>},
    ],
  },
  about: {
    title:'About ScanItPrintIt & Enclope Enterprises',
    description:'ScanItPrintIt by Enclope Enterprises helps Indian copy shops and cyber cafes receive QR document orders through a Windows print agent.',
    heading:'Built around the everyday print counter.',kicker:'About ScanItPrintIt',
    sections:[
      {id:'company',title:'A product by Enclope Enterprises',content:<><p>ScanItPrintIt connects a customer’s phone browser with a shop’s document ordering and print queue. It is designed for Indian copy shops, xerox centres and cyber cafes that already have a Windows PC and printer.</p><p>The aim is practical: keep the document, selected print settings and payment status together so staff spend less time matching files with instructions.</p></>},
      {id:'responsibilities',title:'Software supports the shop’s workflow',content:<><p>The customer opens a shop QR, uploads a file and chooses print settings. The Windows agent receives eligible jobs for the configured printer. The owner chooses pricing and automatic printing or approval mode.</p><p>The shop remains responsible for its printer, paper, consumables, print quality and customer handover. Compatibility and payment setup should be checked before accepting customer orders.</p><DocumentLink href="/setup">See how setup works →</DocumentLink></>},
      {id:'evaluate',title:'Try it with your own equipment',content:<><p>The 24-hour free trial includes 10 free prints. Use it to evaluate your usual documents on your own printer, check the output and decide whether the workflow fits your counter.</p><p>The dashboard image on our homepage shows the actual application with clearly labelled example orders. It is an interface preview, not a customer case study.</p><a href={DOWNLOAD_URL}>Get it from Microsoft Store →</a></>},
      {id:'contact',title:'Talk to the team',content:<><p>For setup, compatibility, billing or file-handling questions, contact Enclope Enterprises via <a href={SUPPORT_WHATSAPP_URL} target="_blank" rel="noreferrer">WhatsApp at {SUPPORT_PHONE}</a> or email {supportEmail}.</p><DocumentLink href="/contact">What to include in a support request →</DocumentLink></>},
    ],
  },
  contact: {
    title:'Contact & Print Shop Setup Support | ScanItPrintIt',
    description:'Contact Enclope Enterprises for a ScanItPrintIt trial, Windows printer setup, order troubleshooting, billing or privacy support.',
    heading:'Let’s get your shop ready.',kicker:'Contact & support',
    sections:[
      {id:'reach-us',title:'Contact Enclope Enterprises',content:<>{businessAddress}<p>WhatsApp: <a href={SUPPORT_WHATSAPP_URL} target="_blank" rel="noreferrer">{SUPPORT_PHONE}</a><br />Email: {supportEmail}</p><p>WhatsApp links open a conversation for you to send. They do not automatically create a shop account or activate a trial.</p></>},
      {id:'new-shop',title:'For a new shop or a free trial',content:<><p>Start the trial directly in the Windows app. For help with setup, tell us your printer model, Windows version and whether a Windows test page prints.</p><a href={DOWNLOAD_URL}>Get the Windows app to start your trial →</a></>},
      {id:'order-help',title:'For an existing print order',content:<><p>Contact the shop owner first with the order number. If the owner cannot resolve it, select Report an issue on the order page or contact ScanItPrintIt. Include the approximate time, what the order screen shows and what physically printed. Never retry blindly when some pages may already have printed.</p><p>Do not share your password, pairing code, payment credentials or a sensitive document in a support message. For screenshots, hide unrelated personal information.</p><DocumentLink href="/setup#troubleshooting">Try the troubleshooting checklist →</DocumentLink></>},
      {id:'billing-privacy',title:'For billing or privacy questions',content:<><p>Email your shop or order reference and describe the issue. State whether it concerns software billing, a customer payment, a temporary document or an account record.</p><p>For a deletion request, use the guidance on our <DocumentLink href="/privacy">privacy and file-handling page</DocumentLink>. Software-plan details are on the <DocumentLink href="/pricing">pricing page</DocumentLink>.</p></>},
    ],
  },
};

export const dynamicParams = false;
export function generateStaticParams() { return Object.keys(guides).map(guide => ({guide})); }
export async function generateMetadata({params}:{params:Promise<{guide:string}>}) {
  const {guide} = await params; const content = guides[guide];
  if (!content) notFound();
  return pageMetadata(content.title, content.description, `/${guide}`);
}
export default async function GuidePage({params}:{params:Promise<{guide:string}>}) {
  const {guide} = await params; const content = guides[guide];
  if (!content) notFound();
  const breadcrumbs = {'@context':'https://schema.org','@type':'BreadcrumbList',itemListElement:[{'@type':'ListItem',position:1,name:'Home',item:SITE_URL},{'@type':'ListItem',position:2,name:content.kicker,item:`${SITE_URL}/${guide}`}]};
  return <MarketingShell currentPath={`/${guide}`}>
    <script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify(breadcrumbs).replace(/</g,'\\u003c')}} />
    <header className={guide === 'pricing' ? `${styles.guideHero} ${styles.pricingHero}` : styles.guideHero}><nav aria-label="Breadcrumb" className={styles.breadcrumb}><DocumentLink href="/">Home</DocumentLink><span aria-hidden="true">/</span><span aria-current="page">{content.kicker}</span></nav><p className={styles.eyebrow}>{content.kicker}</p><h1>{content.heading}</h1><p className={styles.lead}>{content.description}</p></header>
    <div className={styles.guideBody}>{content.sections.map(section => <section className={styles.guideSection} id={section.id} key={section.id}><h2>{section.title}</h2>{section.content}</section>)}<div className={styles.actions}><DocumentLink className={styles.buttonSecondary} href="/">Back to ScanItPrintIt</DocumentLink><a className={styles.button} href={DOWNLOAD_URL}>Get the Windows app for a free trial ↗</a></div></div>
  </MarketingShell>;
}
