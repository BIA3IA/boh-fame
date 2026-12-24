-- Names and brands of products already saved, made readable like cleanProductText (packages/domain/src/text/product-name.ts):
-- HTML entities decoded, spaces squeezed, the brand once in the name. Also the product copied into saved list rows.
-- Idempotent: a clean name stays as it is. docs/decisions.md, «Nomi dei prodotti leggibili».
CREATE FUNCTION "boh_0050_decode"(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
	out text := '';
	rest text := t;
	m text[];
	pos int;
	body text;
	code bigint;
	rep text;
BEGIN
	IF t IS NULL OR position('&' in t) = 0 THEN
		RETURN t;
	END IF;
	LOOP
		m := regexp_match(rest, '&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,8});');
		EXIT WHEN m IS NULL;
		body := m[1];
		pos := position('&' || body || ';' in rest);
		IF left(body, 1) = '#' THEN
			IF substr(body, 2, 1) IN ('x', 'X') THEN
				code := ('x' || lpad(substr(body, 3), 8, '0'))::bit(32)::bigint;
			ELSE
				code := substr(body, 2)::bigint;
			END IF;
			IF code <= 0 OR code > 1114111 OR code BETWEEN 55296 AND 57343 THEN
				rep := chr(65533);
			ELSE
				rep := chr(code::int);
			END IF;
		ELSE
			rep := CASE body
				WHEN 'amp' THEN '&' WHEN 'lt' THEN '<' WHEN 'gt' THEN '>' WHEN 'quot' THEN '"' WHEN 'apos' THEN ''''
				WHEN 'nbsp' THEN chr(160) WHEN 'ndash' THEN '–' WHEN 'mdash' THEN '—' WHEN 'hellip' THEN '…'
				WHEN 'rsquo' THEN '’' WHEN 'lsquo' THEN '‘' WHEN 'rdquo' THEN '”' WHEN 'ldquo' THEN '“'
				WHEN 'laquo' THEN '«' WHEN 'raquo' THEN '»' WHEN 'deg' THEN '°' WHEN 'frac12' THEN '½'
				WHEN 'frac14' THEN '¼' WHEN 'frac34' THEN '¾' WHEN 'times' THEN '×' WHEN 'middot' THEN '·'
				WHEN 'agrave' THEN 'à' WHEN 'aacute' THEN 'á' WHEN 'egrave' THEN 'è' WHEN 'eacute' THEN 'é'
				WHEN 'igrave' THEN 'ì' WHEN 'iacute' THEN 'í' WHEN 'ograve' THEN 'ò' WHEN 'oacute' THEN 'ó'
				WHEN 'ugrave' THEN 'ù' WHEN 'uacute' THEN 'ú' WHEN 'Agrave' THEN 'À' WHEN 'Egrave' THEN 'È'
				WHEN 'Eacute' THEN 'É' WHEN 'Igrave' THEN 'Ì' WHEN 'Ograve' THEN 'Ò' WHEN 'Ugrave' THEN 'Ù'
				WHEN 'ccedil' THEN 'ç' WHEN 'ntilde' THEN 'ñ' WHEN 'euro' THEN '€' WHEN 'copy' THEN '©'
				WHEN 'reg' THEN '®' WHEN 'trade' THEN '™'
				ELSE '&' || body || ';'
			END;
		END IF;
		out := out || substr(rest, 1, pos - 1) || rep;
		rest := substr(rest, pos + length(body) + 2);
	END LOOP;
	RETURN out || rest;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "boh_0050_decode_all"(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
	next text := "boh_0050_decode"(t);
BEGIN
	-- Until nothing changes: a list that encoded twice («&amp;amp;») reads «&». Each change shortens the text.
	WHILE next IS DISTINCT FROM t LOOP
		t := next;
		next := "boh_0050_decode"(t);
	END LOOP;
	RETURN t;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "boh_0050_squeeze"(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
	SELECT btrim(regexp_replace(t, '[[:space:]\u00a0\u2028\u2029\ufeff]+', ' ', 'g'), ' ')
$$;--> statement-breakpoint
CREATE FUNCTION "boh_0050_brand_once"(name text, brand text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
	b text := "boh_0050_squeeze"(coalesce(brand, ''));
	pat text;
	stop int;
	tail text;
	out text;
BEGIN
	IF name IS NULL OR length(b) < 2 THEN
		RETURN name;
	END IF;
	pat := '(?<![[:alnum:]])' || regexp_replace(b, '([.*+?^${}()|\[\]\\])', '\\\1', 'g') || '(?![[:alnum:]])';
	stop := regexp_instr(name, pat, 1, 1, 1, 'i');
	IF stop = 0 THEN
		RETURN name;
	END IF;
	-- The tail keeps the last character of the first copy, so the look-behind sees what precedes it.
	tail := regexp_replace(substr(name, stop - 1), pat, ' ', 'gi');
	out := "boh_0050_squeeze"(substr(name, 1, stop - 2) || tail);
	RETURN CASE WHEN out = '' THEN name ELSE out END;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "boh_0050_name"(name text, brand text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
	-- A name that would come out empty stays as it was.
	SELECT coalesce(nullif("boh_0050_brand_once"("boh_0050_squeeze"("boh_0050_decode_all"(name)), "boh_0050_squeeze"("boh_0050_decode_all"(brand))), ''), name)
$$;--> statement-breakpoint
UPDATE "products" SET
	"name" = "boh_0050_name"("name", "brand"),
	"brand" = nullif("boh_0050_squeeze"("boh_0050_decode_all"("brand")), '')
WHERE "name" IS DISTINCT FROM "boh_0050_name"("name", "brand")
	OR "brand" IS DISTINCT FROM nullif("boh_0050_squeeze"("boh_0050_decode_all"("brand")), '');--> statement-breakpoint
UPDATE "shopping_items" SET "content" = jsonb_set(
	jsonb_set("content", '{product,name}', to_jsonb("boh_0050_name"("content"->'product'->>'name', "content"->'product'->>'brand'))),
	'{product,brand}',
	coalesce(to_jsonb(nullif("boh_0050_squeeze"("boh_0050_decode_all"("content"->'product'->>'brand')), '')), 'null'::jsonb)
)
WHERE jsonb_typeof("content"->'product') = 'object'
	AND jsonb_typeof("content"->'product'->'name') = 'string'
	AND (
		"content"->'product'->>'name' IS DISTINCT FROM "boh_0050_name"("content"->'product'->>'name', "content"->'product'->>'brand')
		OR "content"->'product'->>'brand' IS DISTINCT FROM nullif("boh_0050_squeeze"("boh_0050_decode_all"("content"->'product'->>'brand')), '')
	);--> statement-breakpoint
DROP FUNCTION "boh_0050_name"(text, text);--> statement-breakpoint
DROP FUNCTION "boh_0050_brand_once"(text, text);--> statement-breakpoint
DROP FUNCTION "boh_0050_squeeze"(text);--> statement-breakpoint
DROP FUNCTION "boh_0050_decode_all"(text);--> statement-breakpoint
DROP FUNCTION "boh_0050_decode"(text);
