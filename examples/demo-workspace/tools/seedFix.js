import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const pricingPath = resolve("src/pricing.js");
const fixedPricingSource = `export function calculateSubtotal(items) {
  return items.reduce(
    (total, item) => total + item.unitPrice * item.quantity,
    0,
  );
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

await writeFile(pricingPath, fixedPricingSource, "utf8");
console.log(`Restored fixed demo source in ${pricingPath}`);
