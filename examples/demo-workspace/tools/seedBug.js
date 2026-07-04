import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const pricingPath = resolve("src/pricing.js");
const buggyPricingSource = `export function calculateSubtotal(items) {
  return items.reduce((total, item) => total + item.unitPrice, 0);
}

export function applyMemberDiscount(subtotal, isMember) {
  if (!isMember) {
    return subtotal;
  }

  return subtotal - 5;
}

export function calculateFinalTotal(items, isMember) {
  const subtotal = calculateSubtotal(items);
  return applyMemberDiscount(subtotal, isMember);
}
`;

await writeFile(pricingPath, buggyPricingSource, "utf8");
console.log(`Seeded demo bug in ${pricingPath}`);
