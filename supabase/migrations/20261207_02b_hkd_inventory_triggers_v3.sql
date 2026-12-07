-- =============================================================================
-- MIGRATION 02b: Inventory Triggers V3 & sync_inventory_quantity() Fix for HKD
-- Mirrors 20261206_02_fix_inventory_triggers_v3.sql onto schema hkd.
-- =============================================================================

BEGIN;
SET search_path TO hkd;

CREATE OR REPLACE FUNCTION hkd.get_return_inventory_sign(p_return_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_related UUID;
BEGIN
    SELECT related_order_id INTO v_related
    FROM hkd.vgvina_return_vouchers
    WHERE id = p_return_id;

    IF v_related IS NULL THEN RETURN 1; END IF;

    IF EXISTS (SELECT 1 FROM hkd.vgvina_sales_orders WHERE id = v_related) THEN
        RETURN 1;
    END IF;

    IF EXISTS (SELECT 1 FROM hkd.vgvina_purchase_orders WHERE id = v_related) THEN
        RETURN -1;
    END IF;

    RETURN 1;
END;
$$;

CREATE OR REPLACE FUNCTION hkd.update_inventory_on_transfer_header_update()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE rec RECORD;
BEGIN
    IF (OLD.from_facility_id IS DISTINCT FROM NEW.from_facility_id OR OLD.to_facility_id IS DISTINCT FROM NEW.to_facility_id) THEN
        FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
            IF OLD.status IN ('PENDING', 'COMPLETED') THEN
                PERFORM hkd.adjust_inventory(rec.product_id, OLD.from_facility_id, rec.quantity);
            END IF;
            IF OLD.status = 'COMPLETED' THEN
                PERFORM hkd.adjust_inventory(rec.product_id, OLD.to_facility_id, -rec.quantity);
            END IF;

            IF NEW.status IN ('PENDING', 'COMPLETED') THEN
                PERFORM hkd.adjust_inventory(rec.product_id, NEW.from_facility_id, -rec.quantity);
            END IF;
            IF NEW.status = 'COMPLETED' THEN
                PERFORM hkd.adjust_inventory(rec.product_id, NEW.to_facility_id, rec.quantity);
            END IF;
        END LOOP;

    ELSIF (OLD.status IS DISTINCT FROM NEW.status) THEN
        IF (OLD.status = 'PENDING' AND NEW.status = 'COMPLETED') THEN
            FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM hkd.adjust_inventory(rec.product_id, NEW.to_facility_id, rec.quantity);
            END LOOP;

        ELSIF (OLD.status = 'COMPLETED' AND NEW.status = 'CANCELLED') THEN
            FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM hkd.adjust_inventory(rec.product_id, OLD.from_facility_id, rec.quantity);
                PERFORM hkd.adjust_inventory(rec.product_id, OLD.to_facility_id, -rec.quantity);
            END LOOP;

        ELSIF (OLD.status = 'PENDING' AND NEW.status = 'CANCELLED') THEN
            FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM hkd.adjust_inventory(rec.product_id, OLD.from_facility_id, rec.quantity);
            END LOOP;

        ELSIF (OLD.status = 'COMPLETED' AND NEW.status = 'PENDING') THEN
            FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM hkd.adjust_inventory(rec.product_id, OLD.to_facility_id, -rec.quantity);
            END LOOP;

        ELSIF (OLD.status = 'CANCELLED' AND NEW.status = 'PENDING') THEN
            FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM hkd.adjust_inventory(rec.product_id, NEW.from_facility_id, -rec.quantity);
            END LOOP;

        ELSIF (OLD.status = 'CANCELLED' AND NEW.status = 'COMPLETED') THEN
            FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM hkd.adjust_inventory(rec.product_id, NEW.from_facility_id, -rec.quantity);
                PERFORM hkd.adjust_inventory(rec.product_id, NEW.to_facility_id, rec.quantity);
            END LOOP;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION hkd.update_inventory_on_scrapping_item()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_facility UUID;
    v_status   TEXT;
    v_old_fac  UUID;
    v_old_stat TEXT;
BEGIN
    IF (TG_OP = 'INSERT') THEN
        SELECT facility_id, status INTO v_facility, v_status
        FROM hkd.vgvina_scrapping_vouchers WHERE id = NEW.scrapping_id;
        IF v_status IN ('COMPLETED', 'APPROVED') THEN
            PERFORM hkd.adjust_inventory(NEW.product_id, v_facility, -NEW.quantity);
        END IF;

    ELSIF (TG_OP = 'UPDATE') THEN
        SELECT facility_id, status INTO v_old_fac, v_old_stat
        FROM hkd.vgvina_scrapping_vouchers WHERE id = OLD.scrapping_id;
        SELECT facility_id, status INTO v_facility, v_status
        FROM hkd.vgvina_scrapping_vouchers WHERE id = NEW.scrapping_id;

        IF OLD.product_id IS DISTINCT FROM NEW.product_id OR OLD.scrapping_id IS DISTINCT FROM NEW.scrapping_id THEN
            IF v_old_stat IN ('COMPLETED', 'APPROVED') THEN
                PERFORM hkd.adjust_inventory(OLD.product_id, v_old_fac, OLD.quantity);
            END IF;
            IF v_status IN ('COMPLETED', 'APPROVED') THEN
                PERFORM hkd.adjust_inventory(NEW.product_id, v_facility, -NEW.quantity);
            END IF;
        ELSIF v_status IN ('COMPLETED', 'APPROVED') THEN
            PERFORM hkd.adjust_inventory(NEW.product_id, v_facility, OLD.quantity - NEW.quantity);
        END IF;

    ELSIF (TG_OP = 'DELETE') THEN
        SELECT facility_id, status INTO v_facility, v_status
        FROM hkd.vgvina_scrapping_vouchers WHERE id = OLD.scrapping_id;
        IF v_status IN ('COMPLETED', 'APPROVED') THEN
            PERFORM hkd.adjust_inventory(OLD.product_id, v_facility, OLD.quantity);
        END IF;
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION hkd.update_inventory_on_scrapping_status_change()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE rec RECORD;
BEGIN
    IF (OLD.status IN ('COMPLETED', 'APPROVED') AND NEW.status IN ('COMPLETED', 'APPROVED') AND OLD.facility_id IS DISTINCT FROM NEW.facility_id) THEN
        FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_scrapping_voucher_items WHERE scrapping_id = NEW.id LOOP
            PERFORM hkd.adjust_inventory(rec.product_id, OLD.facility_id, rec.quantity);
            PERFORM hkd.adjust_inventory(rec.product_id, NEW.facility_id, -rec.quantity);
        END LOOP;
    ELSIF (OLD.status NOT IN ('COMPLETED', 'APPROVED') AND NEW.status IN ('COMPLETED', 'APPROVED')) THEN
        FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_scrapping_voucher_items WHERE scrapping_id = NEW.id LOOP
            PERFORM hkd.adjust_inventory(rec.product_id, NEW.facility_id, -rec.quantity);
        END LOOP;
    ELSIF (OLD.status IN ('COMPLETED', 'APPROVED') AND NEW.status NOT IN ('COMPLETED', 'APPROVED')) THEN
        FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_scrapping_voucher_items WHERE scrapping_id = NEW.id LOOP
            PERFORM hkd.adjust_inventory(rec.product_id, OLD.facility_id, rec.quantity);
        END LOOP;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION hkd.update_inventory_on_return_item()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_facility UUID;
    v_status   TEXT;
    v_sign     INTEGER;
    v_old_fac  UUID;
    v_old_stat TEXT;
    v_old_sign INTEGER;
BEGIN
    IF (TG_OP = 'INSERT') THEN
        SELECT hkd.get_return_facility(id), status, hkd.get_return_inventory_sign(id)
        INTO v_facility, v_status, v_sign
        FROM hkd.vgvina_return_vouchers WHERE id = NEW.return_id;

        IF v_status IN ('COMPLETED', 'APPROVED') THEN
            PERFORM hkd.adjust_inventory(NEW.product_id, v_facility, v_sign * NEW.quantity);
        END IF;

    ELSIF (TG_OP = 'UPDATE') THEN
        SELECT hkd.get_return_facility(id), status, hkd.get_return_inventory_sign(id)
        INTO v_old_fac, v_old_stat, v_old_sign
        FROM hkd.vgvina_return_vouchers WHERE id = OLD.return_id;

        SELECT hkd.get_return_facility(id), status, hkd.get_return_inventory_sign(id)
        INTO v_facility, v_status, v_sign
        FROM hkd.vgvina_return_vouchers WHERE id = NEW.return_id;

        IF OLD.product_id IS DISTINCT FROM NEW.product_id OR OLD.return_id IS DISTINCT FROM NEW.return_id THEN
            IF v_old_stat IN ('COMPLETED', 'APPROVED') THEN
                PERFORM hkd.adjust_inventory(OLD.product_id, v_old_fac, -v_old_sign * OLD.quantity);
            END IF;
            IF v_status IN ('COMPLETED', 'APPROVED') THEN
                PERFORM hkd.adjust_inventory(NEW.product_id, v_facility, v_sign * NEW.quantity);
            END IF;
        ELSIF v_status IN ('COMPLETED', 'APPROVED') THEN
            PERFORM hkd.adjust_inventory(NEW.product_id, v_facility, v_sign * (NEW.quantity - OLD.quantity));
        END IF;

    ELSIF (TG_OP = 'DELETE') THEN
        SELECT hkd.get_return_facility(id), status, hkd.get_return_inventory_sign(id)
        INTO v_facility, v_status, v_sign
        FROM hkd.vgvina_return_vouchers WHERE id = OLD.return_id;

        IF v_status IN ('COMPLETED', 'APPROVED') THEN
            PERFORM hkd.adjust_inventory(OLD.product_id, v_facility, -v_sign * OLD.quantity);
        END IF;
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION hkd.update_inventory_on_return_status_change()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    rec RECORD;
    v_facility UUID;
    v_sign INTEGER;
BEGIN
    IF (OLD.status NOT IN ('COMPLETED', 'APPROVED') AND NEW.status IN ('COMPLETED', 'APPROVED')) THEN
        v_facility := hkd.get_return_facility(NEW.id);
        v_sign := hkd.get_return_inventory_sign(NEW.id);
        FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_return_voucher_items WHERE return_id = NEW.id LOOP
            PERFORM hkd.adjust_inventory(rec.product_id, v_facility, v_sign * rec.quantity);
        END LOOP;

    ELSIF (OLD.status IN ('COMPLETED', 'APPROVED') AND NEW.status NOT IN ('COMPLETED', 'APPROVED')) THEN
        v_facility := hkd.get_return_facility(OLD.id);
        v_sign := hkd.get_return_inventory_sign(OLD.id);
        FOR rec IN SELECT product_id, quantity FROM hkd.vgvina_return_voucher_items WHERE return_id = NEW.id LOOP
            PERFORM hkd.adjust_inventory(rec.product_id, v_facility, -v_sign * rec.quantity);
        END LOOP;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION hkd.sync_inventory_quantity(p_product_id UUID DEFAULT NULL)
RETURNS TABLE(
    product_id   UUID,
    facility_id  UUID,
    sku          TEXT,
    name         TEXT,
    old_quantity NUMERIC,
    new_quantity NUMERIC
)
LANGUAGE plpgsql
AS $$
BEGIN
    DROP TABLE IF EXISTS _old_inv;
    CREATE TEMP TABLE _old_inv ON COMMIT DROP AS
        SELECT inv.product_id, inv.facility_id, inv.quantity
        FROM hkd.vgvina_inventory inv
        WHERE p_product_id IS NULL OR inv.product_id = p_product_id;

    DELETE FROM hkd.vgvina_inventory inv
    WHERE p_product_id IS NULL OR inv.product_id = p_product_id;

    INSERT INTO hkd.vgvina_inventory (product_id, facility_id, quantity)
    SELECT m.product_id, m.facility_id, ROUND(SUM(m.delta)::NUMERIC, 4)
    FROM (
        SELECT i.product_id, o.facility_id, i.quantity::NUMERIC AS delta
        FROM hkd.vgvina_purchase_order_items i
        JOIN hkd.vgvina_purchase_orders o ON o.id = i.order_id
        WHERE o.facility_id IS NOT NULL AND o.status IN ('COMPLETED', 'DELIVERED')

        UNION ALL

        SELECT i.product_id, o.facility_id, -i.quantity::NUMERIC
        FROM hkd.vgvina_sales_order_items i
        JOIN hkd.vgvina_sales_orders o ON o.id = i.order_id
        WHERE o.facility_id IS NOT NULL AND o.status IN ('COMPLETED', 'DELIVERED')

        UNION ALL

        SELECT i.product_id, t.from_facility_id, -i.quantity::NUMERIC
        FROM hkd.vgvina_internal_transfer_items i
        JOIN hkd.vgvina_internal_transfers t ON t.id = i.transfer_id
        WHERE t.from_facility_id IS NOT NULL AND t.status IN ('PENDING', 'COMPLETED')

        UNION ALL

        SELECT i.product_id, t.to_facility_id, i.quantity::NUMERIC
        FROM hkd.vgvina_internal_transfer_items i
        JOIN hkd.vgvina_internal_transfers t ON t.id = i.transfer_id
        WHERE t.to_facility_id IS NOT NULL AND t.status = 'COMPLETED'

        UNION ALL

        SELECT i.product_id, v.facility_id, -i.quantity::NUMERIC
        FROM hkd.vgvina_scrapping_voucher_items i
        JOIN hkd.vgvina_scrapping_vouchers v ON v.id = i.scrapping_id
        WHERE v.facility_id IS NOT NULL AND v.status IN ('COMPLETED', 'APPROVED')

        UNION ALL

        SELECT i.product_id,
               hkd.get_return_facility(v.id) AS facility_id,
               (hkd.get_return_inventory_sign(v.id) * i.quantity::NUMERIC) AS delta
        FROM hkd.vgvina_return_voucher_items i
        JOIN hkd.vgvina_return_vouchers v ON v.id = i.return_id
        WHERE hkd.get_return_facility(v.id) IS NOT NULL AND v.status IN ('COMPLETED', 'APPROVED')
    ) m
    WHERE p_product_id IS NULL OR m.product_id = p_product_id
    GROUP BY m.product_id, m.facility_id;

    RETURN QUERY
    SELECT
        i.product_id,
        i.facility_id,
        p.sku,
        p.name,
        COALESCE(o.quantity, 0)::NUMERIC AS old_quantity,
        i.quantity::NUMERIC              AS new_quantity
    FROM hkd.vgvina_inventory i
    JOIN hkd.vgvina_products p ON p.id = i.product_id
    LEFT JOIN _old_inv o ON o.product_id = i.product_id AND o.facility_id = i.facility_id
    WHERE (p_product_id IS NULL OR i.product_id = p_product_id)
      AND COALESCE(o.quantity, 0) <> i.quantity;
END;
$$;

COMMIT;
