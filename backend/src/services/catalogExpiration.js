import { query } from "../database/connection.js";
import { withTenantSchema } from "../db/tenantSession.js";

export async function expireLaunches(db) {
  await db.run(`DELETE FROM catalog_category_products cp USING catalog_categories c
    WHERE c.id=cp.category_id AND (c.slug='lancamentos' OR lower(trim(c.name)) IN ('lançamentos','lancamentos'))
    AND cp.created_at<=now()-interval '720 hours'`);
  await db.run(`DELETE FROM catalog_campaign_products cp USING catalog_campaigns c
    WHERE c.id=cp.campaign_id AND (c.slug='lancamentos' OR lower(trim(c.name)) IN ('lançamentos','lancamentos'))
    AND cp.created_at<=now()-interval '720 hours'`);
  await db.run(
    "UPDATE jewelry_inventory SET is_new=0 WHERE is_new=1 AND launch_started_at<=now()-interval '720 hours'",
  );
}

export function startCatalogExpiration() {
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    try {
      const { rows } = await query("SELECT id FROM platform.tenants WHERE status='ativo'");
      for (const { id } of rows) {
        try {
          await withTenantSchema(id, expireLaunches);
        } catch (error) {
          console.error("[catalog] lançamentos", id, error.message);
        }
      }
    } catch (error) {
      console.error("[catalog] lançamentos", error.message);
    } finally {
      running = false;
    }
  }
  setInterval(run, 3600000).unref();
  void run();
}
