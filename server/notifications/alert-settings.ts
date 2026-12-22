import { sql, type SQL } from 'drizzle-orm';
import { ALERTS_OPEN, DEFAULT_ALERT_SETTINGS, type AlertChangeType, type AlertSettings } from '../../shared/alerts.js';

// Reading and saving each user's alert filters (WHA-82).

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

const toSettings = (row: any): AlertSettings => ({
  minCvss: row.min_cvss === null ? null : Number(row.min_cvss),
  minEpss: row.min_epss === null ? null : Number(row.min_epss),
  kevOnly: row.kev_only,
  changeTypes: row.change_types as AlertChangeType[],
});

export async function getAlertSettings(db: Executor, userId: number): Promise<AlertSettings> {
  const { rows } = await db.execute(sql`SELECT * FROM alert_settings WHERE user_id = ${userId}`);
  return rows[0] ? toSettings(rows[0]) : DEFAULT_ALERT_SETTINGS;
}

export async function saveAlertSettings(db: Executor, userId: number, s: AlertSettings): Promise<void> {
  await db.execute(sql`
    INSERT INTO alert_settings (user_id, min_cvss, min_epss, kev_only, change_types)
    VALUES (${userId}, ${s.minCvss}, ${s.minEpss}, ${s.kevOnly}, ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(s.changeTypes)}::jsonb)))
    ON CONFLICT (user_id) DO UPDATE SET min_cvss = EXCLUDED.min_cvss, min_epss = EXCLUDED.min_epss,
      kev_only = EXCLUDED.kev_only, change_types = EXCLUDED.change_types, updated_at = now()`);
}

/** Alerts are for the admin only until ALERTS_OPEN is true. */
export async function alertsAvailable(db: Executor, userId: number): Promise<boolean> {
  if (ALERTS_OPEN) return true;
  const admin = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  if (!admin) return false;
  const { rows } = await db.execute(sql`SELECT 1 FROM users WHERE id = ${userId} AND lower(email) = ${admin}`);
  return rows.length === 1;
}
