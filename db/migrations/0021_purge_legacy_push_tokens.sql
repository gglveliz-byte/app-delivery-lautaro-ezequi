-- Purga los tokens push legados (fcm_token). Se compartían entre cuentas/roles en un mismo
-- teléfono y provocaban notificaciones a usuarios que no tenían sesión en esa cuenta.
-- El envío de push ahora usa exclusivamente la tabla device_tokens (una cuenta/rol por token).
UPDATE "users" SET "fcm_token" = NULL WHERE "fcm_token" IS NOT NULL;--> statement-breakpoint
UPDATE "drivers" SET "fcm_token" = NULL WHERE "fcm_token" IS NOT NULL;--> statement-breakpoint
UPDATE "customers" SET "fcm_token" = NULL WHERE "fcm_token" IS NOT NULL;
