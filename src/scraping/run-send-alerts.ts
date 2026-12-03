import { createDbFromConfig } from "../lib/db/client";
import {
  EMAIL_DELIVERY_FIRST_HOUR,
  EMAIL_DELIVERY_LAST_HOUR,
  argentinaTimeLabel,
  argentinaWeekday,
  isAlertWeekdayEnabled,
  isEmailDeliveryWindow,
} from "../lib/schedule";
import { offerMatchFromAlertRow } from "./alerts/from-row";
import { getSendAlertsConfig, isDryRun, isForceAlert, isIgnoreSchedule } from "./config";
import {
  FALLBACK_JOB_SETTINGS,
  argentinaDay,
  loadJobSettings,
  listPendingAlertsForDay,
  markAlertsEmailed,
  wasAlertEmailSentOnDay,
} from "./db";
import { sendAlertEmail } from "./notify/gmail";

export async function runSendAlerts(argv = process.argv): Promise<void> {
  const dryRun = isDryRun(argv);
  const forceSend = isForceAlert(argv) || isIgnoreSchedule(argv);
  const config = getSendAlertsConfig(dryRun);

  const canUseDb = Boolean(config.supabaseUrl && config.supabaseKey);
  const db = canUseDb
    ? createDbFromConfig(config.supabaseUrl!, config.supabaseKey!)
    : null;
  if (!dryRun && !db) {
    throw new Error(
      "SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY son obligatorios fuera de dry-run",
    );
  }

  const jobSettings = db
    ? await loadJobSettings(db, config.alertTo)
    : { ...FALLBACK_JOB_SETTINGS, alertEmail: config.alertTo };

  const day = argentinaDay();
  const dayEnabled = isAlertWeekdayEnabled(jobSettings.alertDays);
  const inDeliveryWindow = isEmailDeliveryWindow();

  if (!forceSend) {
    if (!dayEnabled) {
      console.log(
        `Día sin envío de email (AR ${argentinaWeekday()}). Config: ${jobSettings.alertDays.join(",")}.`,
      );
      return;
    }
    if (!inDeliveryWindow) {
      console.log(
        `Fuera de ventana de email (AR ${argentinaWeekday()} ${argentinaTimeLabel()}). ` +
          `Entre ${EMAIL_DELIVERY_FIRST_HOUR}:00 y ${EMAIL_DELIVERY_LAST_HOUR}:00.`,
      );
      return;
    }
  }

  if (!db) {
    console.log("Sin base de datos; no hay alertas pendientes.");
    return;
  }

  if (!forceSend && (await wasAlertEmailSentOnDay(db, day))) {
    console.log(`Digest de email ya enviado hoy (${day}, AR).`);
    return;
  }

  const pending = await listPendingAlertsForDay(db, day);
  const matches = pending
    .map(offerMatchFromAlertRow)
    .filter((match): match is NonNullable<typeof match> => match !== null);

  if (matches.length === 0) {
    console.log(`Sin alertas pendientes de email hasta ${day}.`);
    return;
  }

  console.log(
    `Envío de alertas · digest diario · día=${day} · pendientes=${matches.length} · dryRun=${dryRun}`,
  );

  if (dryRun) {
    for (const match of matches) {
      console.log(`- ${match.trackedName}: ${match.triggers.map((t) => t.message).join(" | ")}`);
    }
    return;
  }

  const alertTo = jobSettings.alertEmail ?? config.alertTo;

  await sendAlertEmail({
    user: config.gmailUser!,
    appPassword: config.gmailAppPassword!,
    to: alertTo!,
    matches,
  });
  console.log(`Email enviado a ${alertTo} (${matches.length} ofertas)`);

  await markAlertsEmailed(db, pending.map((alert) => alert.id));
}