// Switch to true to restore the saved basket, drawer and multi-pack checkout together.
export const BASKET_ENABLED: boolean = false;

export const PACK_SIZES = [4, 7, 14, 21] as const;
export type PackSize = (typeof PACK_SIZES)[number];

export const FLAVOUR_NAMES = {
  PLN: "Plain", STR: "Strawberry", BFC: "Black Forest Chocolate", MNG: "Mango", MIX: "Mixed",
} as const;
export type PackFlavour = keyof typeof FLAVOUR_NAMES;
export const PACK_FLAVOURS = Object.keys(FLAVOUR_NAMES) as PackFlavour[];

const MIX: Record<PackSize, Record<"BFC" | "STR" | "MNG", number>> = {
  4:  { BFC: 1, STR: 2, MNG: 1 },
  7:  { BFC: 2, STR: 3, MNG: 2 },
  14: { BFC: 4, STR: 6, MNG: 4 },
  21: { BFC: 6, STR: 9, MNG: 6 },
};

export function mixDescription(size: PackSize) {
  return Object.entries(MIX[size]).map(([sku, qty]) => `${qty} ${sku}`).join(", ");
}

type BasketOption = {
  id: string; flavour: PackFlavour; label: string; detail: string;
  size: number; contents: Record<string, number>;
};

export function packOption(size: PackSize, flavour: PackFlavour): BasketOption {
  return {
    id: `pack:${size}:${flavour}`, flavour, size,
    label: `${FLAVOUR_NAMES[flavour]} · ${size}-bottle pack`,
    detail: flavour === "MIX" ? mixDescription(size) : `${size} × 250ml`,
    contents: flavour === "MIX" ? MIX[size] : { [flavour]: size },
  };
}

const options = new Map<string, BasketOption>();
for (const size of PACK_SIZES) {
  for (const flavour of PACK_FLAVOURS) {
    const pack = packOption(size, flavour);
    options.set(pack.id, pack);
  }
}
// Baskets saved before packs were introduced store individual bottles by SKU.
for (const flavour of PACK_FLAVOURS) {
  if (flavour !== "MIX") options.set(flavour, {
    id: flavour, flavour, size: 1, label: FLAVOUR_NAMES[flavour], detail: "250ml",
    contents: { [flavour]: 1 },
  });
}

// Only catalogue packs can start a direct checkout (never legacy bottle IDs).
export function singlePack(id: unknown) {
  const option = typeof id === "string" ? options.get(id) : undefined;
  return option && option.size > 1 ? option : undefined;
}

export function directCheckoutURL(id: string) {
  return "/checkout?pack=" + encodeURIComponent(id);
}

export function unpackBasket(stored: Readonly<Record<string, string>>) {
  const bottles: Record<string, number> = {};
  const lines: (BasketOption & { qty: number })[] = [];
  for (const [id, value] of Object.entries(stored)) {
    const option = options.get(id);
    const qty = Number(value);
    if (!option || !Number.isSafeInteger(qty) || qty <= 0) continue;
    lines.push({ ...option, qty });
    for (const [sku, perPack] of Object.entries(option.contents)) {
      bottles[sku] = (bottles[sku] ?? 0) + qty * perPack;
    }
  }
  return { lines, bottles };
}
