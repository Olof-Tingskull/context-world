CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'cw_sv') THEN
    CREATE TEXT SEARCH CONFIGURATION cw_sv ( COPY = swedish );
    -- No unaccent here: the Swedish stemmer needs å/ä/ö (unaccent first would turn "smörgås" into "smorg").
    -- cw_en applies unaccent, so accent-free queries still match whole words.
    ALTER TEXT SEARCH CONFIGURATION cw_sv ALTER MAPPING FOR hword, hword_part, word WITH swedish_stem;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'cw_en') THEN
    CREATE TEXT SEARCH CONFIGURATION cw_en ( COPY = english );
    ALTER TEXT SEARCH CONFIGURATION cw_en ALTER MAPPING FOR hword, hword_part, word WITH unaccent, english_stem;
  END IF;
END $$;
