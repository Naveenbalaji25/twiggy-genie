/**
 * Map cuisines/categories to locally hosted, original generated food photos.
 * Zero external hotlinks — fast, reliable, and license-safe.
 */
export function getCuisineImage(cuisine: string): string {
  const c = cuisine.toLowerCase();
  if (c.includes("south")) return "/images/south-indian.jpg";
  if (c.includes("north") || c.includes("mughlai") || c.includes("punjabi") || c.includes("tandoor")) {
    return "/images/north-indian.jpg";
  }
  if (c.includes("biryani") || c.includes("hyderabadi") || c.includes("rice") || c.includes("coastal") || c.includes("seafood")) {
    return "/images/biryani.jpg";
  }
  if (c.includes("chinese") || c.includes("asian") || c.includes("noodle") || c.includes("fast") || c.includes("street")) {
    return "/images/chinese.jpg";
  }
  if (c.includes("dessert") || c.includes("sweet") || c.includes("bakery") || c.includes("cafe") || c.includes("beverage")) {
    return "/images/desserts.jpg";
  }
  return "/images/hero-feast.jpg";
}

export const CUISINE_CATEGORIES = [
  { label: "All", value: "" },
  { label: "South Indian", value: "South Indian" },
  { label: "North Indian", value: "North Indian" },
  { label: "Biryani", value: "Biryani" },
  { label: "Chinese", value: "Chinese" },
  { label: "Street Food", value: "Street Food" },
  { label: "Healthy", value: "Healthy" },
  { label: "Desserts", value: "Desserts" },
  { label: "Seafood", value: "Seafood" },
] as const;
