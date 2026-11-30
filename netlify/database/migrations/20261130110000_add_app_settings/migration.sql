-- 运行时配置表：存 AI 识别密钥等可变配置，后台改完立即生效（免重新部署）
CREATE TABLE IF NOT EXISTS "app_settings" (
  "key" text PRIMARY KEY NOT NULL,
  "value" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
