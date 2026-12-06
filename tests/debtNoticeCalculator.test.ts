import { describe, it, expect } from 'vitest';
import { buildDebtNoticePreview } from '../src/utils/debtNoticeCalculator';
import { Partner, PartnerType, TransactionType } from '../types';

const customer: Partner = {
    id: 'cust-1',
    name: 'Khách hàng A',
    type: PartnerType.CUSTOMER,
    address: '',
    phone: '0900000001',
    email: '',
    assigned_user_ids: [],
    facility_ids: []
};

describe('debtNoticeCalculator (T06, T07, T08, T10)', () => {
    it('T08: excludes PENDING and CANCELLED orders from debt notice', () => {
        const res = buildDebtNoticePreview({
            partner: customer,
            partnerType: PartnerType.CUSTOMER,
            dateRange: { from: '2026-12-01', to: '2026-12-31' },
            orders: [
                { id: 'so-1', code: 'SO-1', customer_id: 'cust-1', status: 'COMPLETED', order_date: '2026-12-02T09:00:00+07:00', total_amount: 5000000, items: [] },
                { id: 'so-2', code: 'SO-2', customer_id: 'cust-1', status: 'PENDING', order_date: '2026-12-03T09:00:00+07:00', total_amount: 9900000, items: [] },
                { id: 'so-3', code: 'SO-3', customer_id: 'cust-1', status: 'CANCELLED', order_date: '2026-12-04T09:00:00+07:00', total_amount: 3000000, items: [] }
            ],
            transactions: [],
            returnVouchers: []
        });

        expect(res.summary.totalIn).toBe(5000000);
        expect(res.summary.closingRemaining).toBe(5000000);
        expect(res.rows).toHaveLength(1);
    });

    it('T07: handles cash refund EXPENSE on customer return without creating negative debt', () => {
        const res = buildDebtNoticePreview({
            partner: customer,
            partnerType: PartnerType.CUSTOMER,
            dateRange: { from: '2026-12-01', to: '2026-12-31' },
            orders: [
                { id: 'so-1', code: 'SO-1', customer_id: 'cust-1', status: 'COMPLETED', order_date: '2026-12-02T09:00:00+07:00', total_amount: 10000000, items: [] }
            ],
            transactions: [
                {
                    id: 'tx-1', code: 'PT-1', type: TransactionType.INCOME, transaction_date: '2026-12-03T10:00:00+07:00',
                    amount: 10000000, category: '', description: 'Thu đủ', employee_ids: [], employee_names: [],
                    account_name: 'Tiền mặt', facility_name: ''
                },
                {
                    id: 'tx-2', code: 'REFUND-RET-1', type: TransactionType.EXPENSE, transaction_date: '2026-12-05T10:00:00+07:00',
                    amount: 2000000, category: '', description: 'Hoàn tiền mặt', employee_ids: [], employee_names: [],
                    account_name: 'Tiền mặt', facility_name: ''
                },
                {
                    // Virtual TK KN entry must be ignored
                    id: 'tx-virtual', code: 'PT(N)-1', type: TransactionType.INCOME, transaction_date: '2026-12-03T10:00:00+07:00',
                    amount: 10000000, category: '', description: 'Ảo', employee_ids: [], employee_names: [],
                    account_name: 'TK KN', facility_name: ''
                }
            ],
            returnVouchers: [
                {
                    id: 'ret-1', code: 'RET-1', related_order_id: 'so-1', status: 'COMPLETED',
                    return_date: '2026-12-05T09:00:00+07:00', return_fee: 0, discount: 0,
                    items: [{ id: 'ri-1', quantity: 2, price: 1000000, product: { name: 'SP A', sku: 'A', unit: 'kg' } }]
                }
            ]
        });

        expect(res.summary.closingRemaining).toBe(0);
    });

    it('T10: includes cross-period return voucher in February when order was in January', () => {
        const res = buildDebtNoticePreview({
            partner: customer,
            partnerType: PartnerType.CUSTOMER,
            dateRange: { from: '2026-02-01', to: '2026-02-28' },
            orders: [
                { id: 'so-jan', code: 'SO-JAN', customer_id: 'cust-1', status: 'DELIVERED', order_date: '2026-01-28T10:00:00+07:00', total_amount: 10000000, items: [] }
            ],
            transactions: [],
            returnVouchers: [
                {
                    id: 'ret-feb', code: 'RET-FEB', related_order_id: 'so-jan', status: 'APPROVED',
                    return_date: '2026-02-02T10:00:00+07:00', return_fee: 0, discount: 0,
                    items: [{ id: 'ri-1', quantity: 1, price: 2500000, product: { name: 'SP A', sku: 'A', unit: 'cái' } }]
                }
            ]
        });

        expect(res.summary.openingRemaining).toBe(10000000);
        expect(res.summary.totalOut).toBe(2500000);
        expect(res.summary.closingRemaining).toBe(7500000);
        expect(res.rows.some(r => r.code === 'RET-FEB')).toBe(true);
    });
});
