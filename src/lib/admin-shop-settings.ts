import type { Shop } from '@prisma/client';
import type { PriceTier } from './print-pricing';

export function adminShopSettings(shop: Pick<Shop, 'status' | 'autoPrintEnabled' | 'isTestShop' | 'simulationEnabled'> & {
  pricingTiers: readonly PriceTier[];
}) {
  const { status, autoPrintEnabled, isTestShop, simulationEnabled, pricingTiers } = shop;
  return {
    status, autoPrintEnabled, isTestShop, simulationEnabled: isTestShop && simulationEnabled,
    bwPricePerPage: pricingTiers.find(tier => tier.mode === 'BW' && (tier.minPages ?? 1) <= 1)?.pricePerPage ?? 5,
    colorPricePerPage: pricingTiers.find(tier => tier.mode === 'COLOR' && (tier.minPages ?? 1) <= 1)?.pricePerPage ?? 10,
  };
}

export type AdminShopSettings = ReturnType<typeof adminShopSettings>;
