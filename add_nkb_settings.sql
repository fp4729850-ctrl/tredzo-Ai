-- Add Neural Kernel Bands settings column to user_settings
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS enable_nkb BOOLEAN DEFAULT TRUE;
