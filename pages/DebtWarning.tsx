import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useBranch } from '../contexts/BranchContext';
import { useNotification } from '../contexts/NotificationContext';
import { supabase } from '../src/supabaseClient';
import { partnerService } from '../src/services/partnerService';
import { orderService } from '../src/services/orderService';
import { transactionService } from '../src/services/transactionService';
import { Partner, SalesOrder, FinancialTransaction, DebtWarningItem, OverdueOrderInfo, PartnerType, OrderStatus, TransactionType } from '../types';
import SearchableSelect from '../components/ui/SearchableSelect';
import Pagination from '../components/ui/Pagination';
import { ExportIcon, SearchIcon, ChevronLeftIcon, ChevronRightIcon, PrintIcon, CloseIcon } from '../components/icons/Icons';
import PrintVoucherTemplate from '../components/print/PrintVoucherTemplate';
import { fetchAllRows, fetchInChunks } from '../src/utils/supabasePagination';
import { getReturnNetTotal } from '../src/utils/debtNoticeCalculator';
import { isVirtualDebtTransaction } from '../src/utils/dataVisibilityCore';
import { formatDateToYYYYMMDD, getTodayYYYYMMDD } from '../src/utils/dateUtils';
import { getScopedEmployeeFilter, resolveScopedFacilityId } from '../src/utils/rbac';
import { getFileNameWithPrefix } from '../src/utils/excelUtils';

const formatCurrency = (val: number) => {
  return Math.round(val || 0).toLocaleString('vi-VN') + ' ₫';
};

const formatDate = (dateStr: string) => {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};

export const DebtWarning: React.FC = () => {
  const { showNotification } = useNotification();
  const { selectedBranch, selectedFacilityId, currentUser, can } = useBranch();
  const canEditDueDays = can('debt', 'edit') || can('partners', 'edit');

  // State
  const [activeTab, setActiveTab] = useState<'WARNINGS' | 'SETTINGS'>('WARNINGS');
  const [loading, setLoading] = useState(true);
  const [partners, setPartners] = useState<Partner[]>([]);
  const [salesOrders, setSalesOrders] = useState<SalesOrder[]>([]);
  const [transactions, setTransactions] = useState<FinancialTransaction[]>([]);
  const [returnVouchers, setReturnVouchers] = useState<any[]>([]);

  // Filter & Search states
  const [searchTerm, setSearchTerm] = useState('');
  const [warningLevelFilter, setWarningLevelFilter] = useState<string>('ALL'); // ALL | DANGER | WARNING | UPCOMING
  const [amountRangeFilter, setAmountRangeFilter] = useState<string>('ALL'); // ALL | 10M | 50M | 100M

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(25);

  // Settings Tab Pagination
  const [settingsPage, setSettingsPage] = useState(1);
  const [settingsItemsPerPage, setSettingsItemsPerPage] = useState(25);

  // Settings Tab states
  const [editingDueDays, setEditingDueDays] = useState<{ [partnerId: string]: number }>({});
  const [savingPartnerId, setSavingPartnerId] = useState<string | null>(null);
  const [showZeroDaysPartners, setShowZeroDaysPartners] = useState(false);

  // Modals
  const [selectedWarningPartner, setSelectedWarningPartner] = useState<DebtWarningItem | null>(null);
  const [selectedOrderForDetail, setSelectedOrderForDetail] = useState<SalesOrder | OverdueOrderInfo | null>(null);
  const [printNoticeData, setPrintNoticeData] = useState<any | null>(null);

  useEffect(() => {
    fetchData();
  }, [selectedFacilityId, currentUser]);

  const fetchData = async () => {
    try {
      setLoading(true);

      const scopedFacility = resolveScopedFacilityId(selectedFacilityId, currentUser);

      const partnersPromise = (async () => {
        try {
          const allPartners = await fetchAllRows<any>((from, to) =>
            supabase
              .from('vgvina_partners')
              .select('id, name, phone, address, tax_code, payment_due_days, type, payment_term, assigned_user_id')
              .order('id', { ascending: true })
              .range(from, to)
          );
          return allPartners.filter(p =>
            !p.type ||
            p.type === PartnerType.CUSTOMER ||
            String(p.type).toUpperCase() === 'CUSTOMER' ||
            String(p.type) === 'Khách hàng'
          );
        } catch (err) {
          console.error('Error fetching partners:', err);
          return [];
        }
      })();

      const ordersPromise = (async () => {
        try {
          const data = await fetchAllRows<any>((from, to) => {
            let q = supabase
              .from('vgvina_sales_orders')
              .select('id, code, order_date, total_amount, amount_paid, status, facility_id, customer_id, notes, partner:customer_id(name), facility:facility_id(name)')
              .in('status', ['COMPLETED', 'DELIVERED'])
              .order('order_date', { ascending: false })
              .range(from, to);
            if (scopedFacility) q = q.eq('facility_id', scopedFacility);
            return q;
          });

          return (data || []).map((o: any) => ({
            ...o,
            customer_name: o.partner?.name || '',
            facility_name: o.facility?.name || '',
            items: []
          }));
        } catch (e) {
          console.error('Error in ordersPromise:', e);
          return [];
        }
      })();

      const txnsPromise = (async () => {
        try {
          const data = await fetchAllRows<any>((from, to) => {
            let q = supabase
              .from('vgvina_financial_transactions')
              .select('id, code, type, transaction_date, amount, partner_id, facility_id, related_order_id, account:account_id(name)')
              .in('type', ['INCOME', 'EXPENSE'])
              .not('partner_id', 'is', null)
              .order('id', { ascending: true })
              .range(from, to);
            if (scopedFacility) {
              q = q.or(`facility_id.eq.${scopedFacility},facility_id.is.null`);
            }
            return q;
          });
          return (data || []).map((t: any) => ({
            id: String(t.id),
            code: t.code,
            type: t.type,
            transaction_date: t.transaction_date,
            amount: Number(t.amount) || 0,
            partnerId: t.partner_id ? String(t.partner_id) : undefined,
            account_name: Array.isArray(t.account) ? (t.account[0]?.name || '') : ((t.account as any)?.name || ''),
            related_order_id: t.related_order_id ? String(t.related_order_id) : undefined
          }));
        } catch (e) {
          console.error('Error fetching txns:', e);
          return [];
        }
      })();

      const returnsPromise = (async () => {
        try {
          const data = await fetchAllRows<any>((from, to) =>
            supabase
              .from('vgvina_return_vouchers')
              .select('id, related_order_id, status, handling_method, return_fee, discount, items:vgvina_return_voucher_items(quantity, price)')
              .in('status', ['COMPLETED', 'APPROVED'])
              .eq('handling_method', 'Trừ công nợ')
              .order('id', { ascending: true })
              .range(from, to)
          );
          return data || [];
        } catch (e) {
          console.error('Error fetching returns for debt warnings:', e);
          return [];
        }
      })();

      const [customers, ordersData, txnsData, returnsData] = await Promise.all([
        partnersPromise,
        ordersPromise,
        txnsPromise,
        returnsPromise
      ]);

      setPartners(customers || []);
      setSalesOrders(ordersData || []);
      setTransactions(txnsData || []);
      setReturnVouchers(returnsData || []);
    } catch (err: any) {
      console.error('Error fetching data for debt warnings:', err);
      showNotification('Không thể tải dữ liệu cảnh báo nợ', 'error');
    } finally {
      setLoading(false);
    }
  };

  // 1. Calculate FIFO Debt & Overdue Status per Customer (Fast O(N) indexing)
  const debtWarningList = useMemo(() => {
    if (!partners || partners.length === 0 || !salesOrders || salesOrders.length === 0) {
      return [];
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Pre-group sales orders by partner ID & partner Name
    const ordersByPartnerMap = new Map<string, SalesOrder[]>();
    salesOrders.forEach(o => {
      if (o.status !== OrderStatus.COMPLETED && o.status !== OrderStatus.DELIVERED && String(o.status) !== 'COMPLETED' && String(o.status) !== 'DELIVERED') {
        return;
      }
      const keyId = (o as any).customer_id ? String((o as any).customer_id) : '';
      const keyName = o.customer_name ? o.customer_name.trim().toLowerCase() : '';

      if (keyId) {
        if (!ordersByPartnerMap.has(keyId)) ordersByPartnerMap.set(keyId, []);
        ordersByPartnerMap.get(keyId)!.push(o);
      }
      if (keyName) {
        if (!ordersByPartnerMap.has(keyName)) ordersByPartnerMap.set(keyName, []);
        ordersByPartnerMap.get(keyName)!.push(o);
      }
    });

    // Pre-group linked payments by order ID and standalone payments by partner ID
    const linkedPaidByOrderMap = new Map<string, number>();
    const paymentsByPartnerMap = new Map<string, number>();
    const orderByIdMap = new Map<string, SalesOrder>();
    salesOrders.forEach(o => orderByIdMap.set(o.id, o));

    (transactions || []).forEach((t: any) => {
      if (isVirtualDebtTransaction({ code: t.code, account_name: t.account_name })) return;
      const isIncome = t.type === TransactionType.INCOME || String(t.type) === 'INCOME';
      const isExpense = t.type === TransactionType.EXPENSE || String(t.type) === 'EXPENSE';
      if (!isIncome && !isExpense) return;

      const amt = Number(t.amount) || 0;
      if (amt <= 0) return;

      if (isIncome && t.related_order_id && orderByIdMap.has(t.related_order_id)) {
        linkedPaidByOrderMap.set(
          t.related_order_id,
          (linkedPaidByOrderMap.get(t.related_order_id) || 0) + amt
        );
        return;
      }

      const delta = isIncome ? amt : -amt;
      if (t.partnerId) {
        const pId = String(t.partnerId);
        paymentsByPartnerMap.set(pId, (paymentsByPartnerMap.get(pId) || 0) + delta);
      }
      if (t.partner_name) {
        const pName = t.partner_name.trim().toLowerCase();
        paymentsByPartnerMap.set(pName, (paymentsByPartnerMap.get(pName) || 0) + delta);
      }
    });

    // Add approved DEBT_DEDUCTION return vouchers into partner credit pool (reduces FIFO debt)
    (returnVouchers || []).forEach((r: any) => {
      if (r.handling_method && r.handling_method !== 'Trừ công nợ') return;
      const linkedOrder = orderByIdMap.get(r.related_order_id) as any;
      if (!linkedOrder?.customer_id) return;
      const net = getReturnNetTotal(r);
      if (net <= 0) return;
      const pId = String(linkedOrder.customer_id);
      paymentsByPartnerMap.set(pId, (paymentsByPartnerMap.get(pId) || 0) + net);
    });

    const warnings: DebtWarningItem[] = [];
    const scopedEmployeeId = getScopedEmployeeFilter(currentUser, 'debt');

    // Process each partner ONCE in O(1) per lookup
    partners.forEach(partner => {
      if (scopedEmployeeId !== undefined && String((partner as any).assigned_user_id) !== String(scopedEmployeeId)) {
        return;
      }
      let dueDays = Number(partner.payment_due_days) || 0;
      if (dueDays <= 0 && partner.payment_term) {
        const parsed = parseInt(String(partner.payment_term).replace(/\D/g, ''), 10);
        if (!isNaN(parsed) && parsed > 0) {
          dueDays = parsed;
        }
      }

      if (dueDays <= 0) return; // Skip partners without any set debt term (0 days)

      const pId = String(partner.id);
      const pName = partner.name ? partner.name.trim().toLowerCase() : '';

      // Retrieve orders for this partner (de-duplicate by order.id)
      const rawOrders = [
        ...(ordersByPartnerMap.get(pId) || []),
        ...(ordersByPartnerMap.get(pName) || [])
      ];
      if (rawOrders.length === 0) return;

      const orderMap = new Map<string, SalesOrder>();
      rawOrders.forEach(o => orderMap.set(o.id, o));

      const customerOrders = Array.from(orderMap.values())
        .sort((a, b) => new Date(a.order_date).getTime() - new Date(b.order_date).getTime());

      // Track un-deducted initial balance per order (from linked payments, not overwritten amount_paid)
      const orderList = customerOrders.map(o => {
        const total = Number(o.total_amount) || 0;
        const paidAtOrder = linkedPaidByOrderMap.has(o.id)
          ? linkedPaidByOrderMap.get(o.id)!
          : (Number(o.amount_paid) || 0);
        const initialDebt = Math.max(0, total - paidAtOrder);
        return {
          order: o,
          totalAmount: total,
          paidAtOrder,
          remaining: initialDebt
        };
      });

      // Additional payment from Phiếu Thu
      let totalAdditionalPayments = paymentsByPartnerMap.get(pId) || paymentsByPartnerMap.get(pName) || 0;

      // Apply FIFO
      for (const item of orderList) {
        if (totalAdditionalPayments <= 0) break;
        if (item.remaining <= 0) continue;

        if (totalAdditionalPayments >= item.remaining) {
          totalAdditionalPayments -= item.remaining;
          item.remaining = 0;
        } else {
          item.remaining -= totalAdditionalPayments;
          totalAdditionalPayments = 0;
        }
      }

      // Collect overdue orders
      const overdueOrders: OverdueOrderInfo[] = [];
      let totalOverdueForCustomer = 0;
      let maxDaysOverdueForCustomer = 0;

      orderList.forEach(item => {
        if (item.remaining <= 0) return;

        const order = item.order;
        const orderDate = new Date(order.order_date);
        orderDate.setHours(0, 0, 0, 0);

        const dueDate = new Date(orderDate);
        dueDate.setDate(dueDate.getDate() + dueDays);

        const diffTime = today.getTime() - dueDate.getTime();
        const daysOverdue = Math.floor(diffTime / (1000 * 60 * 60 * 24));

        if (daysOverdue > 0 || (daysOverdue >= -2 && daysOverdue <= 0)) {
          if (daysOverdue > maxDaysOverdueForCustomer) {
            maxDaysOverdueForCustomer = daysOverdue;
          }

          totalOverdueForCustomer += item.remaining;

          overdueOrders.push({
            orderId: order.id,
            code: order.code,
            orderDate: order.order_date,
            dueDate: formatDateToYYYYMMDD(dueDate),
            totalAmount: item.totalAmount,
            amountPaid: item.totalAmount - item.remaining,
            remainingAmount: item.remaining,
            daysOverdue: daysOverdue,
            status: order.status,
            facilityId: order.facility_id,
            facilityName: order.facility_name,
            items: order.items || [],
            notes: order.notes
          });
        }
      });

      if (overdueOrders.length > 0) {
        let level: 'DANGER' | 'WARNING' | 'UPCOMING' = 'UPCOMING';
        if (maxDaysOverdueForCustomer > 7) {
          level = 'DANGER';
        } else if (maxDaysOverdueForCustomer >= 1) {
          level = 'WARNING';
        } else {
          level = 'UPCOMING';
        }

        warnings.push({
          partnerId: partner.id,
          partnerName: partner.name,
          phone: partner.phone || '',
          address: partner.address || '',
          taxCode: partner.tax_code,
          paymentDueDays: dueDays,
          overdueOrdersCount: overdueOrders.length,
          totalOverdueAmount: totalOverdueForCustomer,
          maxDaysOverdue: maxDaysOverdueForCustomer,
          warningLevel: level,
          orders: overdueOrders,
          facilityName: partner.facility_ids && partner.facility_ids.length > 0 ? '' : 'Chung'
        });
      }
    });

    return warnings.sort((a, b) => b.maxDaysOverdue - a.maxDaysOverdue);
  }, [partners, salesOrders, transactions, returnVouchers, currentUser]);

  // 2. Filter warnings list with strict Branch & Permission Control
  const filteredWarnings = useMemo(() => {
    let list = debtWarningList;

    // A. Filter by selected branch dropdown
    if (selectedFacilityId && selectedBranch !== 'Tất cả chi nhánh') {
      list = list.filter(item =>
        item.orders.some(o => o.facilityId === selectedFacilityId || (o as any).facility_id === selectedFacilityId)
      );
    }

    // B. Strict Branch Permission Gate: Non-admin users can ONLY see data for assigned facilities
    const isAdmin = currentUser?.is_admin || ['Admin', 'admin', 'Quản trị viên', 'Kế toán HO', 'Ban Lãnh đạo'].includes(currentUser?.role || '');
    if (!isAdmin && currentUser?.assigned_facilities && currentUser.assigned_facilities.length > 0) {
      const allowedFacilityIds = new Set(currentUser.assigned_facilities.map(f => f.id));
      list = list.filter(item =>
        item.orders.some(o => allowedFacilityIds.has(o.facilityId || (o as any).facility_id))
      );
    }

    // Filter by warning level
    if (warningLevelFilter !== 'ALL') {
      list = list.filter(item => item.warningLevel === warningLevelFilter);
    }

    // Filter by amount range
    if (amountRangeFilter === '10M') {
      list = list.filter(item => item.totalOverdueAmount >= 10000000);
    } else if (amountRangeFilter === '50M') {
      list = list.filter(item => item.totalOverdueAmount >= 50000000);
    } else if (amountRangeFilter === '100M') {
      list = list.filter(item => item.totalOverdueAmount >= 100000000);
    }

    // Search filter (Partner name, phone, tax code, order code)
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      list = list.filter(item =>
        item.partnerName.toLowerCase().includes(term) ||
        item.phone.toLowerCase().includes(term) ||
        (item.taxCode && item.taxCode.toLowerCase().includes(term)) ||
        item.orders.some(o => o.code.toLowerCase().includes(term))
      );
    }

    return list;
  }, [debtWarningList, selectedFacilityId, selectedBranch, warningLevelFilter, amountRangeFilter, searchTerm, currentUser]);

  // Summary Metrics
  const summaryMetrics = useMemo(() => {
    const dangerCount = filteredWarnings.filter(w => w.warningLevel === 'DANGER').length;
    const warningCount = filteredWarnings.filter(w => w.warningLevel === 'WARNING').length;
    const upcomingCount = filteredWarnings.filter(w => w.warningLevel === 'UPCOMING').length;

    const totalOverdueAmount = filteredWarnings.reduce((sum, w) => sum + w.totalOverdueAmount, 0);
    const totalOverdueOrders = filteredWarnings.reduce((sum, w) => sum + w.overdueOrdersCount, 0);

    return {
      totalCustomers: filteredWarnings.length,
      dangerCount,
      warningCount,
      upcomingCount,
      totalOverdueAmount,
      totalOverdueOrders
    };
  }, [filteredWarnings]);

  // Pagination for Warnings Table
  const totalPages = Math.ceil(filteredWarnings.length / itemsPerPage) || 1;
  const paginatedWarnings = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return filteredWarnings.slice(start, start + itemsPerPage);
  }, [filteredWarnings, currentPage, itemsPerPage]);

  // Pagination for Settings Tab (Cấu hình Hạn Nợ)
  const filteredSettingsPartners = useMemo(() => {
    if (!partners) return [];
    let list = partners;
    if (!showZeroDaysPartners) {
      list = list.filter(p => {
        let days = Number(p.payment_due_days) || 0;
        if (days <= 0 && p.payment_term) {
          const parsed = parseInt(String(p.payment_term).replace(/\D/g, ''), 10);
          if (!isNaN(parsed) && parsed > 0) days = parsed;
        }
        return days > 0;
      });
    }
    if (!searchTerm) return list;
    const term = searchTerm.toLowerCase();
    return list.filter(p =>
      p.name.toLowerCase().includes(term) ||
      (p.phone && p.phone.includes(term)) ||
      (p.address && p.address.toLowerCase().includes(term)) ||
      (p.tax_code && p.tax_code.toLowerCase().includes(term))
    );
  }, [partners, searchTerm, showZeroDaysPartners]);

  const settingsTotalPages = Math.ceil(filteredSettingsPartners.length / settingsItemsPerPage) || 1;
  const paginatedSettingsPartners = useMemo(() => {
    const start = (settingsPage - 1) * settingsItemsPerPage;
    return filteredSettingsPartners.slice(start, start + settingsItemsPerPage);
  }, [filteredSettingsPartners, settingsPage, settingsItemsPerPage]);

  // Save updated due days for partner
  const handleSavePartnerDueDays = async (partnerId: string) => {
    if (!canEditDueDays) {
      showNotification('Bạn không có quyền chỉnh sửa hạn công nợ.', 'error');
      return;
    }
    const newDays = editingDueDays[partnerId];
    if (newDays === undefined || newDays < 0) return;

    try {
      setSavingPartnerId(partnerId);
      await partnerService.updatePaymentDueDays(partnerId, Number(newDays));

      setPartners(prev =>
        prev.map(p => (p.id === partnerId ? { ...p, payment_due_days: Number(newDays) } : p))
      );

      showNotification('Đã cập nhật hạn nợ khách hàng thành công', 'success');
    } catch (err: any) {
      console.error('Failed to update partner payment_due_days:', err);
      showNotification('Lỗi khi lưu hạn công nợ', 'error');
    } finally {
      setSavingPartnerId(null);
    }
  };

  // Export Excel
  const handleExportExcel = async () => {
    try {
      const XLSX = await import('xlsx-js-style');
      const exportData = filteredWarnings.map((item, index) => ({
        'STT': index + 1,
        'Khách hàng': item.partnerName,
        'Số điện thoại': item.phone,
        'Mã số thuế': item.taxCode || '',
        'Hạn công nợ (ngày)': item.paymentDueDays,
        'Số đơn quá hạn': item.overdueOrdersCount,
        'Tổng tiền nợ đến hạn (VNĐ)': item.totalOverdueAmount,
        'Quá hạn tối đa (ngày)': item.maxDaysOverdue > 0 ? item.maxDaysOverdue : 0,
        'Trạng thái cảnh báo':
          item.warningLevel === 'DANGER'
            ? 'Quá hạn nguy hiểm (>7 ngày)'
            : item.warningLevel === 'WARNING'
            ? 'Quá hạn (1-7 ngày)'
            : 'Sắp đến hạn (1-2 ngày)'
      }));

      const worksheet = XLSX.utils.json_to_sheet(exportData);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'CanhBaoNo');
      XLSX.writeFile(workbook, `${getFileNameWithPrefix(`Bao_Cao_Canh_Bao_No_${getTodayYYYYMMDD()}`)}.xlsx`);
      showNotification('Xuất file Excel thành công', 'success');
    } catch (err: any) {
      console.error('Export Excel failed:', err);
      showNotification('Lỗi khi xuất file Excel', 'error');
    }
  };

  // Open Order Detail Modal (Loads items on demand if empty)
  const handleOpenOrderDetail = async (ord: OverdueOrderInfo) => {
    setSelectedOrderForDetail(ord);
    if (!ord.items || ord.items.length === 0) {
      try {
        const fullOrder = await orderService.getSalesOrderById(ord.orderId);
        if (fullOrder && fullOrder.items) {
          setSelectedOrderForDetail(prev => prev ? { ...prev, items: fullOrder.items } : null);
        }
      } catch (err) {
        console.error('Failed to load order items on demand:', err);
      }
    }
  };

  // Open Debt Notice Print Preview (fetches order items on demand so printed lines are never blank)
  const handlePrintDebtNotice = async (item: DebtWarningItem) => {
    const orderIdsMissingItems = item.orders.filter(o => !o.items || o.items.length === 0).map(o => o.orderId);
    const itemsByOrderId = new Map<string, any[]>();
    if (orderIdsMissingItems.length > 0) {
      try {
        const fetchedItems = await fetchInChunks<any>(orderIdsMissingItems, async (chunkIds) => {
          const { data: rows, error } = await supabase
            .from('vgvina_sales_order_items')
            .select('sales_order_id, quantity, price, product:product_id(name, sku, unit)')
            .in('sales_order_id', chunkIds);
          if (error) throw error;
          return rows || [];
        });
        for (const row of fetchedItems) {
          const list = itemsByOrderId.get(row.sales_order_id) || [];
          list.push(row);
          itemsByOrderId.set(row.sales_order_id, list);
        }
      } catch (err) {
        console.error('Failed to load order items for debt notice print:', err);
      }
    }

    const noticeData = {
      debtType: 'RECEIVABLE',
      partner: {
        name: item.partnerName,
        address: item.address,
        phone: item.phone,
        taxCode: item.taxCode
      },
      partnerType: 'CUSTOMER',
      dateRange: {
        from: item.orders[0]?.orderDate || new Date().toISOString(),
        to: new Date().toISOString()
      },
      transactions: item.orders.map(o => {
        const resolvedItems = (o.items && o.items.length > 0) ? o.items : (itemsByOrderId.get(o.orderId) || []);
        return {
          order_date: o.orderDate,
          code: o.code,
          items: resolvedItems.length > 0
            ? resolvedItems.map((i: any) => ({ product: { name: i.product?.name || i.name || 'Hàng hóa' } }))
            : [{ product: { name: `Đơn hàng ${o.code}` } }],
          total_amount: o.remainingAmount
        };
      }),
      summary: {
        total: item.totalOverdueAmount,
        paid: 0,
        remaining: item.totalOverdueAmount
      },
      bankInfo: {}
    };

    setPrintNoticeData(noticeData);
  };

  useEffect(() => {
    if (printNoticeData) {
      const timer = setTimeout(() => {
        try {
          window.print();
        } catch (e) {
          console.error("Print notice failed", e);
        } finally {
          setPrintNoticeData(null);
        }
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [printNoticeData]);

  return (
    <div className="space-y-6">
      {/* Top Title & Tab Switching */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 bg-white p-4 rounded-lg shadow-sm border border-gray-100">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <span>🚨</span> Cảnh Báo Nợ Đến Hạn & Quá Hạn
          </h1>
          <p className="text-xs text-gray-500 mt-1">
            Theo dõi hạn trả nợ của khách hàng theo thuật toán FIFO (đơn cũ trả trước)
          </p>
        </div>

        <div className="flex items-center bg-gray-100 p-1 rounded-lg">
          <button
            onClick={() => setActiveTab('WARNINGS')}
            className={`px-4 py-2 text-sm font-semibold rounded-md transition-all ${
              activeTab === 'WARNINGS' ? 'bg-white text-[#0066cc] shadow-sm' : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            🚨 Danh sách Cảnh báo ({debtWarningList.length})
          </button>
          {canEditDueDays && (
            <button
              onClick={() => setActiveTab('SETTINGS')}
              className={`px-4 py-2 text-sm font-semibold rounded-md transition-all ${
                activeTab === 'SETTINGS' ? 'bg-white text-[#0066cc] shadow-sm' : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              ⚙️ Cấu hình Hạn Nợ ({partners.length})
            </button>
          )}
        </div>
      </div>

      {activeTab === 'WARNINGS' && (
        <>
          {/* Summary Dashboard Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-lg shadow-sm border-l-4 border-red-500">
              <p className="text-xs font-medium text-gray-500 uppercase">Khách quá hạn nguy hiểm (&gt;7d)</p>
              <p className="text-2xl font-extrabold text-red-600 mt-1">{summaryMetrics.dangerCount} khách</p>
              <p className="text-xs text-gray-400 mt-1">Cần đòi nợ gấp</p>
            </div>

            <div className="bg-white p-4 rounded-lg shadow-sm border-l-4 border-amber-500">
              <p className="text-xs font-medium text-gray-500 uppercase">Khách quá hạn (1 - 7d)</p>
              <p className="text-2xl font-extrabold text-amber-600 mt-1">{summaryMetrics.warningCount} khách</p>
              <p className="text-xs text-gray-400 mt-1">Cần gọi điện nhắc nợ</p>
            </div>

            <div className="bg-white p-4 rounded-lg shadow-sm border-l-4 border-emerald-500">
              <p className="text-xs font-medium text-gray-500 uppercase">Khách sắp đến hạn (1 - 2d)</p>
              <p className="text-2xl font-extrabold text-emerald-600 mt-1">{summaryMetrics.upcomingCount} khách</p>
              <p className="text-xs text-gray-400 mt-1">Chuẩn bị gửi báo nợ</p>
            </div>

            <div className="bg-white p-4 rounded-lg shadow-sm border-l-4 border-[#0066cc]">
              <p className="text-xs font-medium text-gray-500 uppercase">Tổng tiền nợ đến hạn</p>
              <p className="text-2xl font-extrabold text-[#0066cc] mt-1">{formatCurrency(summaryMetrics.totalOverdueAmount)}</p>
              <p className="text-xs text-gray-400 mt-1">Từ {summaryMetrics.totalOverdueOrders} đơn chưa trả</p>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="bg-white p-4 rounded-lg shadow-sm space-y-3">
            <div className="flex flex-col md:flex-row justify-between items-stretch md:items-center gap-3">
              {/* Search input */}
              <div className="relative flex-1">
                <SearchIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-4 h-4" />
                <input
                  type="text"
                  placeholder="Tìm theo tên khách hàng, SĐT, mã đơn SO-..."
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 border border-gray-300 rounded-md text-sm focus:ring-1 focus:ring-[#0066cc] focus:border-[#0066cc]"
                />
              </div>

              {/* Action buttons */}
              <div className="flex items-center gap-2">
                <button
                  onClick={handleExportExcel}
                  className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-white bg-green-600 hover:bg-green-700 rounded-md transition-colors whitespace-nowrap"
                >
                  <ExportIcon className="w-4 h-4" />
                  <span>Xuất Excel</span>
                </button>
              </div>
            </div>

            {/* Sub Filters */}
            <div className="flex flex-wrap items-center gap-3 pt-2 border-t text-sm">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-gray-500">Mức độ:</span>
                <select
                  value={warningLevelFilter}
                  onChange={e => setWarningLevelFilter(e.target.value)}
                  className="px-2.5 py-1 border border-gray-300 rounded-md text-xs font-medium text-gray-700 bg-white"
                >
                  <option value="ALL">Tất cả mức độ</option>
                  <option value="DANGER">🔴 Nguy hiểm (&gt;7 ngày)</option>
                  <option value="WARNING">🟡 Quá hạn (1-7 ngày)</option>
                  <option value="UPCOMING">🟢 Sắp đến hạn (1-2 ngày)</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-gray-500">Dư nợ:</span>
                <select
                  value={amountRangeFilter}
                  onChange={e => setAmountRangeFilter(e.target.value)}
                  className="px-2.5 py-1 border border-gray-300 rounded-md text-xs font-medium text-gray-700 bg-white"
                >
                  <option value="ALL">Tất cả hạn mức</option>
                  <option value="10M">&gt; 10 triệu</option>
                  <option value="50M">&gt; 50 triệu</option>
                  <option value="100M">&gt; 100 triệu</option>
                </select>
              </div>
            </div>
          </div>

          {/* Main Debt Warning Table */}
          <div className="bg-white rounded-lg shadow-sm overflow-hidden">
            {loading ? (
              <div className="flex justify-center items-center h-64">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#0066cc]"></div>
              </div>
            ) : filteredWarnings.length === 0 ? (
              <div className="text-center py-16 text-gray-500">
                <p className="text-lg font-medium">Không có cảnh báo nợ nào phù hợp</p>
                <p className="text-xs mt-1 text-gray-400">Tất cả khách hàng đã thanh toán đúng hạn hoặc chưa cài đặt hạn nợ</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left text-gray-600">
                  <thead className="bg-gray-50 text-gray-700 font-semibold border-b text-xs uppercase tracking-wider">
                    <tr>
                      <th className="px-4 py-3 text-center w-12">STT</th>
                      <th className="px-4 py-3">Khách hàng</th>
                      <th className="px-4 py-3 text-center">Hạn nợ</th>
                      <th className="px-4 py-3 text-center">Đơn quá hạn</th>
                      <th className="px-4 py-3 text-right">Tổng nợ đến hạn</th>
                      <th className="px-4 py-3 text-center">Mức độ</th>
                      <th className="px-4 py-3 text-center w-36">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {paginatedWarnings.map((item, idx) => (
                      <tr key={item.partnerId} className="hover:bg-gray-50 transition-colors">
                        <td className="px-4 py-3.5 text-center text-gray-400">
                          {(currentPage - 1) * itemsPerPage + idx + 1}
                        </td>
                        <td className="px-4 py-3.5">
                          <p className="font-bold text-gray-900">{item.partnerName}</p>
                          <p className="text-xs text-gray-500 mt-0.5">{item.phone} {item.address ? `• ${item.address}` : ''}</p>
                        </td>
                        <td className="px-4 py-3.5 text-center">
                          <span className="inline-block px-2.5 py-1 text-xs font-semibold bg-gray-100 text-gray-800 rounded-full">
                            {item.paymentDueDays} ngày
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-center">
                          <button
                            onClick={() => setSelectedWarningPartner(item)}
                            className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold text-[#0066cc] bg-blue-50 border border-blue-200 rounded-full hover:bg-blue-100 transition-colors"
                          >
                            <span>{item.overdueOrdersCount} đơn</span>
                            <span className="text-[10px] underline">Xem 🔍</span>
                          </button>
                        </td>
                        <td className="px-4 py-3.5 text-right font-extrabold text-red-600">
                          {formatCurrency(item.totalOverdueAmount)}
                        </td>
                        <td className="px-4 py-3.5 text-center">
                          {item.warningLevel === 'DANGER' && (
                            <span className="inline-block px-2.5 py-1 text-xs font-bold text-red-800 bg-red-100 border border-red-200 rounded-full">
                              🔴 Quá {item.maxDaysOverdue}d
                            </span>
                          )}
                          {item.warningLevel === 'WARNING' && (
                            <span className="inline-block px-2.5 py-1 text-xs font-bold text-amber-800 bg-amber-100 border border-amber-200 rounded-full">
                              🟡 Quá {item.maxDaysOverdue}d
                            </span>
                          )}
                          {item.warningLevel === 'UPCOMING' && (
                            <span className="inline-block px-2.5 py-1 text-xs font-bold text-emerald-800 bg-emerald-100 border border-emerald-200 rounded-full">
                              🟢 Sắp đến hạn
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={() => handlePrintDebtNotice(item)}
                              title="Tạo & in Giấy nhắc nợ cho khách hàng"
                              className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-50"
                            >
                              <PrintIcon className="w-3.5 h-3.5" />
                              <span>Nhắc nợ</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination */}
            {!loading && filteredWarnings.length > 0 && (
              <div className="p-4 border-t flex justify-center">
                <Pagination
                  currentPage={currentPage}
                  totalPages={totalPages}
                  onPageChange={setCurrentPage}
                  itemsPerPage={itemsPerPage}
                  onItemsPerPageChange={(val) => { setItemsPerPage(val); setCurrentPage(1); }}
                  totalItems={filteredWarnings.length}
                  prevButtonContent={<ChevronLeftIcon />}
                  nextButtonContent={<ChevronRightIcon />}
                />
              </div>
            )}
          </div>
        </>
      )}

      {/* Tab 2: Settings Tab - Set Payment Due Days per Partner */}
      {activeTab === 'SETTINGS' && (
        <div className="bg-white rounded-lg shadow-sm p-6 space-y-4">
          <div className="border-b pb-4 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4">
            <div>
              <h2 className="text-lg font-bold text-gray-900">Cấu Hình Hạn Công Nợ Cho Khách Hàng</h2>
              <p className="text-xs text-gray-500 mt-1">
                Nhập số ngày hạn trả nợ cho từng khách hàng (Ví dụ: 7 ngày, 10 ngày, 30 ngày). Đơn hàng vượt quá số ngày này sẽ tự động cảnh báo.
              </p>
            </div>
            <div className="text-xs font-semibold text-gray-500 bg-gray-100 px-3 py-1.5 rounded-md self-start sm:self-auto">
              Tổng cộng: <span className="text-[#0066cc] font-bold">{filteredSettingsPartners.length}</span> khách hàng
            </div>
          </div>

          <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 mb-4">
            <div className="relative flex-1 max-w-md">
              <SearchIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-4 h-4" />
              <input
                type="text"
                placeholder="Tìm tên khách hàng, SĐT, mã số thuế..."
                value={searchTerm}
                onChange={e => { setSearchTerm(e.target.value); setSettingsPage(1); }}
                className="w-full pl-9 pr-4 py-2 border border-gray-300 rounded-md text-sm focus:ring-1 focus:ring-[#0066cc]"
              />
            </div>

            <label className="flex items-center gap-2 text-xs font-medium text-gray-600 cursor-pointer select-none bg-gray-50 px-3 py-2 rounded-md border">
              <input
                type="checkbox"
                checked={showZeroDaysPartners}
                onChange={e => { setShowZeroDaysPartners(e.target.checked); setSettingsPage(1); }}
                className="w-4 h-4 text-[#0066cc] rounded border-gray-300 focus:ring-[#0066cc]"
              />
              <span>Hiển thị cả khách hàng 0 ngày</span>
            </label>
          </div>

          <div className="overflow-x-auto border rounded-lg">
            <table className="w-full text-sm text-left text-gray-600">
              <thead className="bg-gray-50 text-gray-700 font-semibold border-b text-xs uppercase">
                <tr>
                  <th className="px-4 py-3 w-12 text-center">STT</th>
                  <th className="px-4 py-3">Tên Khách Hàng</th>
                  <th className="px-4 py-3">Số Điện Thoại / Địa Chỉ</th>
                  <th className="px-4 py-3 text-center w-48">Hạn Công Nợ (Ngày)</th>
                  <th className="px-4 py-3 text-center w-28">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {paginatedSettingsPartners.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-center py-8 text-gray-500">
                      Không tìm thấy khách hàng nào phù hợp
                    </td>
                  </tr>
                ) : (
                  paginatedSettingsPartners.map((p, idx) => {
                    const globalIdx = (settingsPage - 1) * settingsItemsPerPage + idx + 1;
                    const currentDays = editingDueDays[p.id] !== undefined ? editingDueDays[p.id] : (p.payment_due_days || 0);
                    const isChanged = editingDueDays[p.id] !== undefined && editingDueDays[p.id] !== (p.payment_due_days || 0);

                    return (
                      <tr key={p.id} className="hover:bg-gray-50 transition-colors">
                        <td className="px-4 py-3 text-center text-gray-400 font-medium">{globalIdx}</td>
                        <td className="px-4 py-3 font-semibold text-gray-900">{p.name}</td>
                        <td className="px-4 py-3 text-xs text-gray-500">{p.phone} {p.address ? `• ${p.address}` : ''}</td>
                        <td className="px-4 py-3 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <input
                              type="number"
                              min="0"
                              max="365"
                              value={currentDays}
                              onChange={e => setEditingDueDays({ ...editingDueDays, [p.id]: Math.max(0, parseInt(e.target.value) || 0) })}
                              className="w-24 px-3 py-1.5 border border-gray-300 rounded text-center font-bold text-[#0066cc] focus:ring-1 focus:ring-[#0066cc]"
                            />
                            <span className="text-xs text-gray-500 font-medium">ngày</span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <button
                            onClick={() => handleSavePartnerDueDays(p.id)}
                            disabled={!isChanged || savingPartnerId === p.id}
                            className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
                              isChanged
                                ? 'bg-[#0066cc] text-white hover:bg-[#0052a3]'
                                : 'bg-gray-100 text-gray-400 cursor-not-allowed'
                            }`}
                          >
                            {savingPartnerId === p.id ? 'Đang lưu...' : 'Lưu'}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Controls for Settings Tab */}
          {filteredSettingsPartners.length > 0 && (
            <div className="pt-4 border-t flex justify-center">
              <Pagination
                currentPage={settingsPage}
                totalPages={settingsTotalPages}
                onPageChange={setSettingsPage}
                itemsPerPage={settingsItemsPerPage}
                onItemsPerPageChange={(val) => { setSettingsItemsPerPage(val); setSettingsPage(1); }}
                totalItems={filteredSettingsPartners.length}
                prevButtonContent={<ChevronLeftIcon />}
                nextButtonContent={<ChevronRightIcon />}
              />
            </div>
          )}
        </div>
      )}

      {/* Drill-down Level 1 Modal: Overdue Orders List for a Customer */}
      {selectedWarningPartner && (
        <div className="fixed inset-0 bg-black bg-opacity-60 z-50 flex justify-center items-center p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-4xl max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center border-b p-4">
              <div>
                <h3 className="text-lg font-bold text-gray-900">
                  Danh sách đơn hàng chưa trả: <span className="text-[#0066cc]">{selectedWarningPartner.partnerName}</span>
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Hạn công nợ: <strong className="text-gray-800">{selectedWarningPartner.paymentDueDays} ngày</strong> • Số điện thoại: {selectedWarningPartner.phone}
                </p>
              </div>
              <button onClick={() => setSelectedWarningPartner(null)} className="text-gray-400 hover:text-gray-700 p-2">
                <CloseIcon />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              <div className="overflow-x-auto border rounded-lg">
                <table className="w-full text-sm text-left text-gray-600">
                  <thead className="bg-gray-50 text-gray-700 font-semibold border-b text-xs uppercase">
                    <tr>
                      <th className="px-3 py-2.5 text-center">STT</th>
                      <th className="px-3 py-2.5">Mã Đơn</th>
                      <th className="px-3 py-2.5 text-center">Ngày đơn</th>
                      <th className="px-3 py-2.5 text-center">Ngày đến hạn</th>
                      <th className="px-3 py-2.5 text-right">Tổng tiền</th>
                      <th className="px-3 py-2.5 text-right">Đã trả</th>
                      <th className="px-3 py-2.5 text-right">Còn nợ</th>
                      <th className="px-3 py-2.5 text-center">Số ngày quá hạn</th>
                      <th className="px-3 py-2.5 text-center">Chi tiết</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {selectedWarningPartner.orders.map((ord, idx) => (
                      <tr key={ord.orderId} className="hover:bg-blue-50/50 transition-colors">
                        <td className="px-3 py-2.5 text-center text-gray-400">{idx + 1}</td>
                        <td className="px-3 py-2.5 font-bold text-gray-900">{ord.code}</td>
                        <td className="px-3 py-2.5 text-center">{formatDate(ord.orderDate)}</td>
                        <td className="px-3 py-2.5 text-center font-medium text-gray-700">{formatDate(ord.dueDate)}</td>
                        <td className="px-3 py-2.5 text-right">{formatCurrency(ord.totalAmount)}</td>
                        <td className="px-3 py-2.5 text-right text-green-600 font-medium">{formatCurrency(ord.amountPaid)}</td>
                        <td className="px-3 py-2.5 text-right font-bold text-red-600">{formatCurrency(ord.remainingAmount)}</td>
                        <td className="px-3 py-2.5 text-center">
                          {ord.daysOverdue > 0 ? (
                            <span className="font-bold text-red-600">Quá {ord.daysOverdue} ngày</span>
                          ) : (
                            <span className="font-semibold text-emerald-600">Còn {Math.abs(ord.daysOverdue)} ngày</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <button
                            onClick={() => handleOpenOrderDetail(ord)}
                            className="px-2.5 py-1 text-xs font-semibold text-[#0066cc] bg-white border border-[#0066cc] rounded hover:bg-blue-50"
                          >
                            Xem 🔍
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="border-t p-4 flex justify-between items-center bg-gray-50 rounded-b-lg">
              <span className="text-sm font-bold text-gray-800">
                Tổng cộng nợ: <strong className="text-red-600 text-lg">{formatCurrency(selectedWarningPartner.totalOverdueAmount)}</strong>
              </span>
              <button
                onClick={() => setSelectedWarningPartner(null)}
                className="px-4 py-2 text-sm font-medium bg-gray-200 text-gray-800 rounded-md hover:bg-gray-300"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Drill-down Level 2 Modal: Order Itemized Details */}
      {selectedOrderForDetail && (
        <div className="fixed inset-0 bg-black bg-opacity-70 z-[60] flex justify-center items-center p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-3xl max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center border-b p-4">
              <div>
                <h3 className="text-lg font-bold text-gray-900">
                  Chi Tiết Đơn Hàng: <span className="text-[#0066cc]">{selectedOrderForDetail.code}</span>
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Ngày tạo: {formatDate(selectedOrderForDetail.order_date || (selectedOrderForDetail as any).orderDate)}
                </p>
              </div>
              <button onClick={() => setSelectedOrderForDetail(null)} className="text-gray-400 hover:text-gray-700 p-2">
                <CloseIcon />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              <div className="overflow-x-auto border rounded-lg">
                <table className="w-full text-sm text-left text-gray-600">
                  <thead className="bg-gray-100 text-gray-700 font-semibold border-b text-xs uppercase">
                    <tr>
                      <th className="px-3 py-2 text-center w-12">STT</th>
                      <th className="px-3 py-2">Tên sản phẩm</th>
                      <th className="px-3 py-2 text-center">ĐVT</th>
                      <th className="px-3 py-2 text-center">Số lượng</th>
                      <th className="px-3 py-2 text-right">Đơn giá</th>
                      <th className="px-3 py-2 text-right">Thành tiền</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {(selectedOrderForDetail.items || []).map((item, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-2 text-center text-gray-400">{idx + 1}</td>
                        <td className="px-3 py-2 font-medium text-gray-800">
                          {item.product?.name || (item as any).name || 'Sản phẩm'}
                        </td>
                        <td className="px-3 py-2 text-center text-xs">{item.product?.unit || 'Kg'}</td>
                        <td className="px-3 py-2 text-center font-bold">{item.quantity}</td>
                        <td className="px-3 py-2 text-right">{formatCurrency(item.price)}</td>
                        <td className="px-3 py-2 text-right font-bold text-gray-900">
                          {formatCurrency(item.quantity * item.price)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {selectedOrderForDetail.notes && (
                <div className="p-3 bg-gray-50 border rounded text-xs text-gray-600">
                  <strong>Ghi chú đơn hàng:</strong> {selectedOrderForDetail.notes}
                </div>
              )}
            </div>

            <div className="border-t p-4 flex justify-between items-center bg-gray-50 rounded-b-lg">
              <div className="text-sm font-bold">
                <span>Tổng giá trị đơn: </span>
                <span className="text-[#0066cc] text-base">{formatCurrency(selectedOrderForDetail.total_amount || (selectedOrderForDetail as any).totalAmount)}</span>
              </div>
              <button
                onClick={() => setSelectedOrderForDetail(null)}
                className="px-4 py-2 text-sm font-medium bg-gray-200 text-gray-800 rounded-md hover:bg-gray-300"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hidden Print Container for Printable Debt Notice */}
      {printNoticeData && createPortal(
        <div id="print-section" className="hidden print:block bg-white p-0 m-0 z-[100]">
          <PrintVoucherTemplate voucherType="debt-notice" data={printNoticeData} />
        </div>,
        document.body
      )}
    </div>
  );
};

export default DebtWarning;
