import { allocateCents, calculateDiscount, validateCoupon } from "./discounts.js";
import { localTimestamp } from "./utils.js";

const csv = (value) => String(value || "").split(",").map((entry) => entry.trim()).filter(Boolean);
const normalizedCsv = (value) => csv(value).map((entry) => entry.toLocaleLowerCase("pt-BR"));
const amountCents = (amount) => Math.round(Number(amount || 0) * 100);
const money = (cents) => cents / 100;
const quantityOf = (item) => Math.max(Number(item.quantity || item.qty || 1), 1);
const grossCents = (item) => amountCents(item.unit_price ?? item.sale_value ?? item.price) * quantityOf(item);

export function promotionState(promotion, now = new Date()) {
  if (!promotion || promotion.deleted_at || promotion.status === "ended") return "ended";
  if (promotion.status !== "active" || !Number(promotion.is_active ?? 1)) return "paused";
  const [date, localTime] = localTimestamp(now).split(" ");
  const time = localTime.slice(0, 5);
  if (promotion.end_date && (date > promotion.end_date || (date === promotion.end_date && promotion.end_time && time > promotion.end_time))) return "ended";
  if (promotion.start_date && (date < promotion.start_date || (date === promotion.start_date && promotion.start_time && time < promotion.start_time))) return "scheduled";
  if ((!promotion.start_date && promotion.start_time && time < promotion.start_time) ||
      (!promotion.end_date && promotion.end_time && time > promotion.end_time)) return "outside_hours";
  return "active";
}

export function isPromotionActive(promotion, now) {
  return promotionState(promotion, now) === "active";
}

export function promotionMatchesItem(promotion, item) {
  const productId = String(item.product_id || item.id || "");
  const variationId = String(item.variation_id || item.product_variant_id || item.selected_variant_id || "");
  const serviceId = String(item.service_id || "");
  const category = String(item.category || "").toLocaleLowerCase("pt-BR");
  const productIds = csv(promotion.product_ids);
  const variationIds = csv(promotion.variation_ids);
  const serviceIds = csv(promotion.service_ids);
  const categories = normalizedCsv(promotion.category_ids);
  if (csv(promotion.excluded_product_ids).includes(productId) ||
      csv(promotion.excluded_variation_ids).includes(variationId) ||
      normalizedCsv(promotion.excluded_category_ids).includes(category)) return false;
  if (serviceId) return serviceIds.length ? serviceIds.includes(serviceId) :
    !productIds.length && !variationIds.length && !categories.length &&
    !promotion.colors && !promotion.materials && !promotion.stones &&
    !["products", "categories"].includes(promotion.applies_to);
  if (serviceIds.length && !productIds.length && !variationIds.length && !categories.length) return false;
  if (productIds.length && !productIds.includes(productId)) return false;
  if (variationIds.length && !variationIds.includes(variationId)) return false;
  if (categories.length && !categories.includes(category)) return false;
  if (promotion.applies_to === "products" && !productIds.length && !variationIds.length) return false;
  if (promotion.applies_to === "categories" && !categories.length) return false;
  return [["colors", "color"], ["materials", "material"], ["stones", "stone"]].every(([rule, field]) => {
    const requested = normalizedCsv(promotion[rule]);
    const actual = normalizedCsv(item[field] || (field === "color" ? item.selected_color : ""));
    return !requested.length || actual.some((value) => requested.includes(value));
  });
}

function specificity(promotion) {
  if (csv(promotion.variation_ids).length) return 4;
  if (csv(promotion.product_ids).length || csv(promotion.service_ids).length) return 3;
  if (promotion.category_ids || promotion.colors || promotion.materials || promotion.stones) return 2;
  return 1;
}

function promotionEligible(promotion, amount, quantity) {
  return quantity >= Number(promotion.minimum_quantity || 1) && amount >= Number(promotion.minimum_amount || 0) &&
    (!promotion.maximum_amount || amount <= Number(promotion.maximum_amount));
}

export function calculatePromotionDiscount(promotion, amount, quantity = 1) {
  const safeAmount = Math.max(Number(amount || 0), 0);
  const safeQuantity = Math.max(Number(quantity || 1), 1);
  if (!promotionEligible(promotion, safeAmount, safeQuantity))
    return calculateDiscount({ amount: safeAmount, discountType: "fixed", discountValue: 0 });
  let discountType = promotion.discount_type === "fixed" ? "fixed" : "percent";
  let discountValue = promotion.discount_value;
  if (promotion.discount_type === "fixed_price") {
    discountType = "fixed";
    discountValue = Math.max(safeAmount - Number(promotion.fixed_promotional_price ?? promotion.discount_value ?? 0) * safeQuantity, 0);
  }
  if (promotion.discount_type === "buy_x_pay_y") {
    const buy = Math.max(Number(promotion.buy_quantity || 1), 1);
    const pay = Math.min(Math.max(Number(promotion.pay_quantity ?? buy), 0), buy);
    discountType = "fixed";
    discountValue = Math.floor(safeQuantity / buy) * (buy - pay) * (safeAmount / safeQuantity);
  }
  return calculateDiscount({ amount: safeAmount, discountType, discountValue, maximumDiscount: promotion.maximum_discount });
}

// Na finalização, trava as regras na ordem dos IDs. A contagem de usos é
// consultada depois da trava para enxergar pedidos concorrentes já gravados.
export async function loadActivePromotions(db, { clientId = null, forUpdate = false, now } = {}) {
  const rows = await db.all(`SELECT * FROM catalog_promotions WHERE deleted_at IS NULL AND is_active=1 AND status='active'
    ORDER BY id${forUpdate ? " FOR UPDATE" : ""}`);
  const clock = now || new Date();
  const active = rows.filter((row) => isPromotionActive(row, clock));
  const limited = active.filter((row) => row.usage_limit != null || (clientId && row.usage_limit_per_client != null));
  if (!limited.length) return active;
  const usages = await db.all(
    `SELECT promotion_id,COUNT(*) AS total,COUNT(*) FILTER (WHERE client_id=?) AS client_total
       FROM promotion_usages WHERE promotion_id IN (${limited.map(() => "?").join(",")}) GROUP BY promotion_id`,
    [clientId, ...limited.map((row) => row.id)],
  );
  const counts = new Map(usages.map((row) => [row.promotion_id, row]));
  return active.filter((row) => {
    const used = counts.get(row.id);
    return (row.usage_limit == null || Number(used?.total || 0) < Number(row.usage_limit)) &&
      (!clientId || row.usage_limit_per_client == null || Number(used?.client_total || 0) < Number(row.usage_limit_per_client));
  });
}

export function evaluatePromotions(items, promotions) {
  const gross = items.map(grossCents);
  const remaining = [...gross];
  const candidates = promotions.map((promotion) => {
    const matches = items.map((item) => promotionMatchesItem(promotion, item));
    const amount = gross.reduce((sum, cents, index) => sum + (matches[index] ? cents : 0), 0);
    const quantity = items.reduce((sum, item, index) => sum + (matches[index] ? quantityOf(item) : 0), 0);
    const eligible = promotionEligible(promotion, money(amount), quantity);
    const weights = gross.map((cents, index) => matches[index] ? cents : 0);
    if (!eligible) return { promotion, weights, amount, discount: 0 };
    if (promotion.discount_type === "fixed_price") {
      const unitCap = amountCents(promotion.fixed_promotional_price ?? promotion.discount_value);
      const lineDiscounts = weights.map((cents, index) => Math.max(0, cents - unitCap * quantityOf(items[index])));
      const total = lineDiscounts.reduce((sum, cents) => sum + cents, 0);
      const cap = promotion.maximum_discount == null ? total : amountCents(promotion.maximum_discount);
      return { promotion, weights: lineDiscounts, amount, discount: Math.min(total, cap) };
    }
    const discount = amountCents(calculatePromotionDiscount(promotion, money(amount), quantity).discount_amount);
    return { promotion, weights, amount, discount };
  }).filter((candidate) => candidate.discount > 0);
  candidates.sort((a, b) => Number(b.promotion.priority || 0) - Number(a.promotion.priority || 0) ||
    specificity(b.promotion) - specificity(a.promotion) || b.discount - a.discount);
  const selected = [];
  for (const { promotion, weights: eligibleCents, amount, discount } of candidates) {
    if (selected.length && (!selected.every((entry) => entry.is_stackable) || !Number(promotion.is_stackable))) continue;
    const weights = remaining.map((cents, index) => Math.min(cents, eligibleCents[index]));
    const applied = Math.min(discount, weights.reduce((sum, cents) => sum + cents, 0));
    if (!applied) continue;
    allocateCents(applied, weights).forEach((cents, index) => { remaining[index] -= cents; });
    selected.push({
      id: promotion.id, name: promotion.name, badge: promotion.badge, legal_text: promotion.legal_text,
      original_amount: money(amount), discount_amount: money(applied),
      is_stackable: Boolean(Number(promotion.is_stackable)),
      visible_in_catalog: Boolean(Number(promotion.visible_in_catalog ?? 1)),
      stackable_with_coupon: Boolean(Number(promotion.stackable_with_coupon)),
    });
  }
  const subtotal = gross.reduce((sum, cents) => sum + cents, 0);
  const final = remaining.reduce((sum, cents) => sum + cents, 0);
  return {
    original_amount: money(subtotal), discount_amount: money(subtotal - final), final_amount: money(final),
    promotions: selected, itemDiscountCents: gross.map((cents, index) => cents - remaining[index]),
  };
}

export async function quotePromotions(db, context = {}, options = {}) {
  const items = Array.isArray(context.items) ? context.items : [];
  return evaluatePromotions(items, await loadActivePromotions(db, options));
}

export function decoratePublicPromotionPrices(items, promotions) {
  function display(item, variant = item) {
    const quote = evaluatePromotions([{
      product_id: item.id, variation_id: variant === item ? null : variant.id,
      category: item.category, material: variant.material || item.material, color: variant.color || item.color,
      stone: item.stone, unit_price: variant.sale_value ?? item.sale_value, quantity: 1,
    }], promotions);
    const advertised = quote.discount_amount > 0 && quote.promotions.every((entry) => entry.visible_in_catalog);
    return {
      promotional_price: advertised ? quote.final_amount : null,
      promotion_base_price: quote.original_amount,
      promotion_ids: advertised ? quote.promotions.map((entry) => entry.id) : [],
    };
  }
  for (const item of items) {
    for (const variant of item.variants) Object.assign(variant, display(item, variant));
    const variants = item.variants.filter((variant) => Number(variant.quantity) > 0);
    const best = variants.reduce((lowest, variant) => {
      const price = variant.promotional_price ?? variant.promotion_base_price;
      return !lowest || price < (lowest.promotional_price ?? lowest.promotion_base_price) ? variant : lowest;
    }, null);
    Object.assign(item, best ? {
      promotional_price: best.promotional_price, promotion_base_price: best.promotion_base_price, promotion_ids: best.promotion_ids,
      price_variant_id: best.id,
    } : item.variants.length ? { promotional_price: null, promotion_ids: [] } : display(item));
  }
}

export async function pricePublicPromotion(db, { items, couponCode, clientId, forUpdate }) {
  const offer = await quotePromotions(db, { items }, { clientId, forUpdate });
  const stacks = offer.promotions.every((row) => row.stackable_with_coupon);
  const coupon = couponCode ? await validateCoupon(db, couponCode, {
    amount: stacks ? offer.final_amount : offer.original_amount, items, client_id: clientId,
  }, { forUpdate }) : null;
  if (coupon && !coupon.valid) return coupon;
  const useCoupon = coupon?.discount_amount > 0 && (stacks || amountCents(coupon.discount_amount) > amountCents(offer.discount_amount));
  const usePromotion = stacks || !useCoupon;
  const promotionCents = usePromotion ? amountCents(offer.discount_amount) : 0;
  const subtotalCents = amountCents(offer.original_amount);
  const couponCents = useCoupon ? Math.min(subtotalCents - promotionCents, amountCents(coupon.discount_amount)) : 0;
  return {
    valid: true, original_amount: offer.original_amount,
    promotion_discount: money(promotionCents), coupon_discount: money(couponCents),
    discount_amount: money(promotionCents + couponCents), final_amount: money(subtotalCents - promotionCents - couponCents),
    promotions: usePromotion ? offer.promotions : [], coupon: couponCents ? coupon.coupon : null,
    itemDiscountCents: usePromotion ? offer.itemDiscountCents : items.map(() => 0),
  };
}

export async function recordPromotionUses(db, promotions, { clientId, saleId = null, appointmentId = null }) {
  for (const promotion of promotions) {
    await db.run(
      `INSERT INTO promotion_usages(promotion_id,client_id,sale_id,appointment_id,original_amount,discount_amount,final_amount,created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [promotion.id, clientId, saleId, appointmentId, promotion.original_amount, promotion.discount_amount,
        money(amountCents(promotion.original_amount) - amountCents(promotion.discount_amount)), localTimestamp()],
    );
  }
}
