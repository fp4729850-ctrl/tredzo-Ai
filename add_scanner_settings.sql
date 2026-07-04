-- Add scanner configuration settings columns to user_settings
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS enable_tredzo_smc BOOLEAN DEFAULT TRUE;
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS enable_gravity_hybrid BOOLEAN DEFAULT TRUE;
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS easy_wick_reject BOOLEAN DEFAULT FALSE;
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS optional_sweep BOOLEAN DEFAULT FALSE;
