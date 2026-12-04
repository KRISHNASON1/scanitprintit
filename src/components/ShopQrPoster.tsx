import Image from 'next/image';
import { Download, ExternalLink } from 'lucide-react';
import styles from './shop-qr-poster.module.css';

export default function ShopQrPoster({ shop }: { shop: { name: string; slug: string } }) {
  const shopPath = '/s/' + encodeURIComponent(shop.slug);
  const posterPath = shopPath + '/poster';

  return <div className={styles.poster}>
    <Image src={posterPath} width={1240} height={1754} unoptimized alt={`Scan to print at ${shop.name}`} />
    <div className={styles.actions}>
      <a className={styles.download} href={posterPath + '?download'} download={`scanitprintit-${shop.slug}-qr.png`}>
        <Download size={16} aria-hidden="true" /> Download poster
      </a>
      <a className={styles.link} href={shopPath} target="_blank" rel="noopener noreferrer">
        Open customer page <ExternalLink size={13} aria-hidden="true" />
      </a>
    </div>
  </div>;
}
