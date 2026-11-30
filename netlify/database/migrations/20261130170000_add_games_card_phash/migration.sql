-- 记录每场每位选手的头像指纹：图库补标注后可自动回填该场卡面，无需重新识别
ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "card_phash" text;
