-- =============================================================================
-- ROLLBACK 02: Restore V2 inventory trigger functions & drop V3 helper
-- =============================================================================

BEGIN;
SET search_path TO public;

DROP FUNCTION IF EXISTS public.get_return_inventory_sign(UUID);

CREATE OR REPLACE FUNCTION public.update_inventory_on_transfer_header_update()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE rec RECORD;
BEGIN
    IF (OLD.from_facility_id IS DISTINCT FROM NEW.from_facility_id OR OLD.to_facility_id IS DISTINCT FROM NEW.to_facility_id) THEN
        FOR rec IN SELECT product_id, quantity FROM public.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
            IF OLD.status IN ('PENDING', 'COMPLETED') THEN
                PERFORM public.adjust_inventory(rec.product_id, OLD.from_facility_id, rec.quantity);
            END IF;
            IF OLD.status = 'COMPLETED' THEN
                PERFORM public.adjust_inventory(rec.product_id, OLD.to_facility_id, -rec.quantity);
            END IF;

            IF NEW.status IN ('PENDING', 'COMPLETED') THEN
                PERFORM public.adjust_inventory(rec.product_id, NEW.from_facility_id, -rec.quantity);
            END IF;
            IF NEW.status = 'COMPLETED' THEN
                PERFORM public.adjust_inventory(rec.product_id, NEW.to_facility_id, rec.quantity);
            END IF;
        END LOOP;
    ELSIF (OLD.status IS DISTINCT FROM NEW.status) THEN
        IF (OLD.status = 'PENDING' AND NEW.status = 'COMPLETED') THEN
            FOR rec IN SELECT product_id, quantity FROM public.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM public.adjust_inventory(rec.product_id, NEW.to_facility_id, rec.quantity);
            END LOOP;
        ELSIF (OLD.status = 'COMPLETED' AND NEW.status = 'CANCELLED') THEN
            FOR rec IN SELECT product_id, quantity FROM public.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM public.adjust_inventory(rec.product_id, OLD.from_facility_id, rec.quantity);
                PERFORM public.adjust_inventory(rec.product_id, OLD.to_facility_id, -rec.quantity);
            END LOOP;
        ELSIF (OLD.status = 'PENDING' AND NEW.status = 'CANCELLED') THEN
            FOR rec IN SELECT product_id, quantity FROM public.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM public.adjust_inventory(rec.product_id, OLD.from_facility_id, rec.quantity);
            END LOOP;
        ELSIF (OLD.status = 'COMPLETED' AND NEW.status = 'PENDING') THEN
            FOR rec IN SELECT product_id, quantity FROM public.vgvina_internal_transfer_items WHERE transfer_id = NEW.id LOOP
                PERFORM public.adjust_inventory(rec.product_id, OLD.to_facility_id, -rec.quantity);
            END LOOP;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_inventory_on_scrapping_item()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_facility UUID;
    v_status   TEXT;
BEGIN
    SELECT facility_id, status INTO v_facility, v_status
    FROM public.vgvina_scrapping_vouchers WHERE id = COALESCE(NEW.scrapping_id, OLD.scrapping_id);

    IF v_status IN ('COMPLETED', 'APPROVED') THEN
        IF (TG_OP = 'INSERT') THEN
            PERFORM public.adjust_inventory(NEW.product_id, v_facility, -NEW.quantity);
        ELSIF (TG_OP = 'UPDATE') THEN
            PERFORM public.adjust_inventory(NEW.product_id, v_facility, OLD.quantity - NEW.quantity);
        ELSIF (TG_OP = 'DELETE') THEN
            PERFORM public.adjust_inventory(OLD.product_id, v_facility, OLD.quantity);
        END IF;
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_inventory_on_scrapping_status_change()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE rec RECORD;
BEGIN
    IF (OLD.status NOT IN ('COMPLETED', 'APPROVED') AND NEW.status IN ('COMPLETED', 'APPROVED')) THEN
        FOR rec IN SELECT product_id, quantity FROM public.vgvina_scrapping_voucher_items WHERE scrapping_id = NEW.id LOOP
            PERFORM public.adjust_inventory(rec.product_id, NEW.facility_id, -rec.quantity);
        END LOOP;
    ELSIF (OLD.status IN ('COMPLETED', 'APPROVED') AND NEW.status NOT IN ('COMPLETED', 'APPROVED')) THEN
        FOR rec IN SELECT product_id, quantity FROM public.vgvina_scrapping_voucher_items WHERE scrapping_id = NEW.id LOOP
            PERFORM public.adjust_inventory(rec.product_id, OLD.facility_id, rec.quantity);
        END LOOP;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_inventory_on_return_item()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_facility UUID;
    v_status   TEXT;
BEGIN
    SELECT public.get_return_facility(id), status INTO v_facility, v_status
    FROM public.vgvina_return_vouchers WHERE id = COALESCE(NEW.return_id, OLD.return_id);

    IF v_status IN ('COMPLETED', 'APPROVED') THEN
        IF (TG_OP = 'INSERT') THEN
            PERFORM public.adjust_inventory(NEW.product_id, v_facility, NEW.quantity);
        ELSIF (TG_OP = 'UPDATE') THEN
            PERFORM public.adjust_inventory(NEW.product_id, v_facility, NEW.quantity - OLD.quantity);
        ELSIF (TG_OP = 'DELETE') THEN
            PERFORM public.adjust_inventory(OLD.product_id, v_facility, -OLD.quantity);
        END IF;
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_inventory_on_return_status_change()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    rec RECORD;
    v_facility UUID;
BEGIN
    IF (OLD.status NOT IN ('COMPLETED', 'APPROVED') AND NEW.status IN ('COMPLETED', 'APPROVED')) THEN
        v_facility := public.get_return_facility(NEW.id);
        FOR rec IN SELECT product_id, quantity FROM public.vgvina_return_voucher_items WHERE return_id = NEW.id LOOP
            PERFORM public.adjust_inventory(rec.product_id, v_facility, rec.quantity);
        END LOOP;
    ELSIF (OLD.status IN ('COMPLETED', 'APPROVED') AND NEW.status NOT IN ('COMPLETED', 'APPROVED')) THEN
        v_facility := public.get_return_facility(OLD.id);
        FOR rec IN SELECT product_id, quantity FROM public.vgvina_return_voucher_items WHERE return_id = NEW.id LOOP
            PERFORM public.adjust_inventory(rec.product_id, v_facility, -rec.quantity);
        END LOOP;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_inventory_quantity(p_product_id UUID DEFAULT NULL)
RETURNS TABLE(product_id UUID, facility_id UUID, sku TEXT, name TEXT, old_quantity NUMERIC, new_quantity NUMERIC)
LANGUAGE plpgsql
AS $$
BEGIN
    DROP TABLE IF EXISTS _old_inv;
    CREATE TEMP TABLE _old_inv ON COMMIT DROP AS
        SELECT inv.product_id, inv.facility_id, inv.quantity FROM public.vgvina_inventory inv
        WHERE p_product_id IS NULL OR inv.product_id = p_product_id;

    DELETE FROM public.vgvina_inventory inv
    WHERE p_product_id IS NULL OR inv.product_id = p_product_id;

    INSERT INTO public.vgvina_inventory (product_id, facility_id, quantity)
    SELECT m.product_id, m.facility_id, ROUND(SUM(m.delta)::NUMERIC, 4)
    FROM (
        SELECT i.product_id, o.facility_id, i.quantity::NUMERIC AS delta
        FROM public.vgvina_purchase_order_items i JOIN public.vgvina_purchase_orders o ON o.id = i.order_id
        WHERE o.facility_id IS NOT NULL AND o.status IN ('COMPLETED', 'DELIVERED')
        UNION ALL
        SELECT i.product_id, o.facility_id, -i.quantity::NUMERIC
        FROM public.vgvina_sales_order_items i JOIN public.vgvina_sales_orders o ON o.id = i.order_id
        WHERE o.facility_id IS NOT NULL AND o.status IN ('COMPLETED', 'DELIVERED')
        UNION ALL
        SELECT i.product_id, t.from_facility_id, -i.quantity::NUMERIC
        FROM public.vgvina_internal_transfer_items i JOIN public.vgvina_internal_transfers t ON t.id = i.transfer_id
        WHERE t.from_facility_id IS NOT NULL AND t.status IN ('PENDING', 'COMPLETED')
        UNION ALL
        SELECT i.product_id, t.to_facility_id, i.quantity::NUMERIC
        FROM public.vgvina_internal_transfer_items i JOIN public.vgvina_internal_transfers t ON t.id = i.transfer_id
        WHERE t.to_facility_id IS NOT NULL AND t.status = 'COMPLETED'
        UNION ALL
        SELECT i.product_id, v.facility_id, -i.quantity::NUMERIC
        FROM public.vgvina_scrapping_voucher_items i JOIN public.vgvina_scrapping_vouchers v ON v.id = i.scrapping_id
        WHERE v.facility_id IS NOT NULL AND v.status IN ('COMPLETED', 'APPROVED')
        UNION ALL
        SELECT i.product_id, public.get_return_facility(v.id), i.quantity::NUMERIC
        FROM public.vgvina_return_voucher_items i JOIN public.vgvina_return_vouchers v ON v.id = i.return_id
        WHERE public.get_return_facility(v.id) IS NOT NULL AND v.status IN ('COMPLETED', 'APPROVED')
    ) m
    WHERE p_product_id IS NULL OR m.product_id = p_product_id
    GROUP BY m.product_id, m.facility_id;

    RETURN QUERY
    SELECT i.product_id, i.facility_id, p.sku, p.name,
           COALESCE(o.quantity, 0)::NUMERIC AS old_quantity,
           i.quantity::NUMERIC AS new_quantity
    FROM public.vgvina_inventory i
    JOIN public.vgvina_products p ON p.id = i.product_id
    LEFT JOIN _old_inv o ON o.product_id = i.product_id AND o.facility_id = i.facility_id
    WHERE (p_product_id IS NULL OR i.product_id = p_product_id)
      AND COALESCE(o.quantity, 0) <> i.quantity;
END;
$$;

COMMIT;
