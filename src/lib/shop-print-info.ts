import { shopAcceptsOrders, trialState } from './shop-trial';

type PrintShopRecord = {
  id: string;
  name: string;
  status: string;
  trial: { endsAt: Date; convertedAt: Date | null } | null;
  pricingTiers: { mode: string; pricePerPage: number }[];
};

export function shopPrintInfo(shop: PrintShopRecord, now = new Date()) {
  return {
    id: shop.id,
    name: shop.name,
    open: shopAcceptsOrders(shop, now),
    trial: trialState(shop.trial, now),
    pricingTiers: shop.pricingTiers,
  };
}

export type ShopPrintInfo = ReturnType<typeof shopPrintInfo>;
