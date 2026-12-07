import React, { useState, useMemo, useEffect } from 'react';
import FilterBar from '../components/ui/FilterBar';
import SummaryCard from '../components/ui/SummaryCard';
import Pagination from '../components/ui/Pagination';
import { Page, OrderStatus } from '../types';
import { DoiTacIcon, ThuChiIcon, ExportIcon, ArrowUpIcon, ChevronDownIcon, ArrowsUpDownIcon, CongNoIcon } from '../components/icons/Icons';
import { useNotification } from '../contexts/NotificationContext';
import { useBranch } from '../contexts/BranchContext';
import { excelUtils } from '../src/utils/excelUtils';
import { supabase } from '../src/supabaseClient';
import { userService } from '../src/services/userService';
import { fetchAllRows } from '../src/utils/supabasePagination';
import { getTimeFilterDateRange, isDateInFilterRange, getTodayYYYYMMDD } from '../src/utils/dateUtils';
import { isManagerUser, getScopedEmployeeFilter, resolveScopedFacilityId } from '../src/utils/rbac';
import { isVirtualDebtTransaction } from '../src/utils/dataVisibilityCore';

const allColumns = [
  { key: 'name', label: 'Khách hàng' },
  { key: 'sale_name', label: 'Sale phụ trách' },
  { key: 'totalAmount', label: 'Tổng tiền đơn' },
  { key: 'amountPaid', label: 'Đã thanh toán' },
  { key: 'remainingDebt', label: 'Còn nợ' },
  { key: 'orderCount', label: 'Số đơn nợ' },
  { key: 'facility_name', label: 'Chi nhánh' },
];

// Modal chi tiết đơn hàng nợ của khách hàng
interface OrderDebtDetail {
  id: string;
  code: string;
  order_date: string;
  total_amount: number;
  amount_paid: number;
  remaining_debt: number;
}

const CustomerDebtDetailModal = ({ 
  isOpen, 
  onClose, 
  partnerName, 
  orders 
}: { 
  isOpen: boolean; 
  onClose: () => void; 
  partnerName: string; 
  orders: OrderDebtDetail[] 
}) => {
  if (!isOpen) return null;

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val);
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return 'N/A';
    try {
      return new Date(dateStr).toLocaleDateString('vi-VN');
    } catch {
      return dateStr;
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex justify-center items-center p-4" onClick={onClose}>
      <div className="bg-white rounded-lg shadow-xl w-full max-w-4xl max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-center border-b p-4">
          <h3 className="text-lg font-bold text-gray-800">Chi tiết hóa đơn còn nợ - {partnerName}</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-800 text-2xl leading-none">&times;</button>
        </div>
        <div className="p-6 overflow-y-auto flex-1 space-y-4">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-xs text-gray-700 uppercase font-semibold">
              <tr>
                <th className="px-4 py-3 text-left">Mã đơn hàng</th>
                <th className="px-4 py-3 text-left">Ngày đơn</th>
                <th className="px-4 py-3 text-right">Tổng giá trị đơn</th>
                <th className="px-4 py-3 text-right">Đã thanh toán (phân bổ)</th>
                <th className="px-4 py-3 text-right">Còn nợ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {orders.map((order) => (
                <tr key={order.id} className="hover:bg-gray-50 transition-colors">
                  <td className="px-4 py-3 font-semibold text-blue-600">{order.code}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatDate(order.order_date)}</td>
                  <td className="px-4 py-3 text-right font-medium text-gray-700">{formatCurrency(order.total_amount)}</td>
                  <td className="px-4 py-3 text-right text-green-600 font-medium">{formatCurrency(order.amount_paid)}</td>
                  <td className="px-4 py-3 text-right font-bold text-red-600">{formatCurrency(order.remaining_debt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="border-t p-4 flex justify-end bg-gray-50 rounded-b-lg">
          <button onClick={onClose} className="px-5 py-2 bg-gray-200 text-gray-800 rounded-lg hover:bg-gray-300 font-medium text-sm">Đóng</button>
        </div>
      </div>
    </div>
  );
};

const DebtAgingReport: React.FC = () => {
  const { selectedFacilityId, selectedBranch, currentUser } = useBranch();
  const { showNotification } = useNotification();
  
  const isManager = useMemo(() => isManagerUser(currentUser), [currentUser]);

  // State quản lý dữ liệu
  const [salesOrders, setSalesOrders] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  
  // State bộ lọc và UI
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedSaleId, setSelectedSaleId] = useState('');
  const [activeTab, setActiveTab] = useState<'CUSTOMER' | 'SALE'>('CUSTOMER');
  const [timeFilter, setTimeFilter] = useState<{ filter: string; dates?: { from: Date; to: Date } }>({ filter: 'All time' });
  
  // Phân trang
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(isMobile ? 10 : 30);
  const [sortConfig, setSortConfig] = useState<{ key: string; direction: 'ascending' | 'descending' } | null>({ key: 'remainingDebt', direction: 'descending' });
  const [visibleColumns] = useState(["name", "sale_name", "totalAmount", "amountPaid", "remainingDebt", "orderCount", "facility_name"]);

  // Chi tiết hóa đơn nợ của 1 khách hàng đang chọn
  const [selectedPartnerDetail, setSelectedPartnerDetail] = useState<{ name: string; orders: OrderDebtDetail[] } | null>(null);

  // Load danh sách users
  useEffect(() => {
    userService.getUsers().then(setUsers).catch(console.error);
  }, []);

  // Fetch dữ liệu đơn hàng và đối soát FIFO với tiền thực thu
  const fetchDebtData = async () => {
    try {
      setLoading(true);

      // 1. Query đơn hàng bán COMPLETED/DELIVERED (có phân trang fetchAllRows & cô lập chi nhánh)
      const currentFacilityId = resolveScopedFacilityId(selectedFacilityId, currentUser);
      const ordersData = await fetchAllRows<any>((from, to) => {
        let ordersQuery = supabase
          .from('vgvina_sales_orders')
          .select(`
            id,
            code,
            order_date,
            total_amount,
            amount_paid,
            status,
            facility_id,
            customer_id,
            vgvina_facilities(name),
            customer:customer_id(
              id,
              name,
              payment_due_days,
              payment_term,
              assigned_user_id
            )
          `)
          .in('status', [OrderStatus.COMPLETED, OrderStatus.DELIVERED])
          .order('order_date', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);

        if (currentFacilityId) {
          ordersQuery = ordersQuery.eq('facility_id', currentFacilityId);
        }
        return ordersQuery;
      });

      // 2. Query các giao dịch thực thu/hoàn tiền của khách hàng (INCOME trừ nợ, EXPENSE hoàn tiền tăng lại nợ; lọc chứng từ ảo bằng JS tránh bẫy NULL NOT IN của SQL)
      const txnsData = await fetchAllRows<any>((from, to) =>
        supabase
          .from('vgvina_financial_transactions')
          .select('id, code, type, partner_id, amount, transaction_date, facility_id, account:account_id(name)')
          .in('type', ['INCOME', 'EXPENSE'])
          .not('partner_id', 'is', null)
          .order('transaction_date', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
      );

      // 4. Query các phiếu trả hàng khách hàng (chỉ trừ công nợ khi handling_method === 'Trừ công nợ')
      const returnsData = await fetchAllRows<any>((from, to) =>
        supabase
          .from('vgvina_return_vouchers')
          .select(`
            id, code, return_date, return_fee, discount, status, handling_method, related_order_id,
            items:vgvina_return_voucher_items ( quantity, price )
          `)
          .in('status', ['COMPLETED', 'APPROVED'])
          .eq('handling_method', 'Trừ công nợ')
          .order('id', { ascending: true })
          .range(from, to)
      );

      // Tổng hợp tiền đã thanh toán thực tế per khách hàng
      // Khi đang lọc 1 chi nhánh, chỉ tính thanh toán thuộc chi nhánh đó HOẶC thanh toán chung (facility_id IS NULL)
      const creditByPartner: Record<string, number> = {};
      (txnsData || []).forEach(t => {
        if (!t.partner_id) return;
        const accName = Array.isArray(t.account) ? t.account[0]?.name : t.account?.name;
        if (isVirtualDebtTransaction({ code: t.code, account_name: accName })) return;
        if (currentFacilityId && t.facility_id && t.facility_id !== currentFacilityId) return;
        const amt = Number(t.amount) || 0;
        const delta = t.type === 'INCOME' ? amt : -amt;
        creditByPartner[t.partner_id] = (creditByPartner[t.partner_id] || 0) + delta;
      });

      const salesOrderMap = new Map((ordersData || []).map(s => [s.id, s]));
      (returnsData || []).forEach(r => {
        const order = salesOrderMap.get(r.related_order_id);
        if (order && order.customer_id) {
          const itemsTotal = (r.items || []).reduce((sum: number, item: any) =>
            sum + Math.round(Number(item.quantity || 0) * Number(item.price || 0)), 0);
          const netTotal = itemsTotal - Number(r.return_fee || 0) - Number(r.discount || 0);
          creditByPartner[order.customer_id] = (creditByPartner[order.customer_id] || 0) + netTotal;
        }
      });

      // 5. Phân bổ tiền thực thu theo nguyên tắc FIFO cho từng đơn hàng của từng khách hàng
      const salesByCustomer: Record<string, any[]> = {};
      (ordersData || []).forEach(s => {
        if (!s.customer_id) return;
        if (!salesByCustomer[s.customer_id]) salesByCustomer[s.customer_id] = [];
        salesByCustomer[s.customer_id].push(s);
      });

      const processedUnpaidOrders: any[] = [];

      for (const customerId of Object.keys(salesByCustomer)) {
        const customerOrders = salesByCustomer[customerId];
        let availableCredit = creditByPartner[customerId] || 0;

        customerOrders.forEach(order => {
          const totalAmount = Number(order.total_amount) || 0;
          let calculatedPaid = 0;
          let calculatedRemaining = 0;

          if (availableCredit >= totalAmount) {
            availableCredit -= totalAmount;
            calculatedPaid = totalAmount;
            calculatedRemaining = 0;
          } else {
            calculatedPaid = availableCredit;
            calculatedRemaining = totalAmount - availableCredit;
            availableCredit = 0;
          }

          if (calculatedRemaining > 0) {
            processedUnpaidOrders.push({
              ...order,
              calculated_total: totalAmount,
              calculated_paid: calculatedPaid,
              calculated_remaining: calculatedRemaining,
            });
          }
        });
      }

      setSalesOrders(processedUnpaidOrders);
    } catch (err) {
      console.error('Lỗi khi tải dữ liệu báo cáo công nợ:', err);
      showNotification('Không thể tải dữ liệu báo cáo công nợ', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDebtData();
  }, [selectedFacilityId, currentUser]);

  // Xử lý thay đổi kích thước màn hình
  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth < 768;
      if (mobile !== isMobile) {
        setIsMobile(mobile);
        setItemsPerPage(mobile ? 10 : 30);
        setCurrentPage(1);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isMobile]);

  // Xử lý sự kiện thay đổi bộ lọc thời gian
  const handleTimeFilterChange = (filter: string, dates?: { from: Date; to: Date }) => {
    setTimeFilter({ filter, dates });
    setCurrentPage(1);
  };

  // Lọc danh sách đơn hàng nợ theo khoảng thời gian được chọn (VN calendar)
  const filteredByTimeSalesOrders = useMemo(() => {
    if (!timeFilter || timeFilter.filter === 'All time') return salesOrders;
    const range = getTimeFilterDateRange(timeFilter.filter, timeFilter.dates);
    if (!range.fromDate && !range.toDate) return salesOrders;
    return salesOrders.filter(order => isDateInFilterRange(order.order_date, range));
  }, [salesOrders, timeFilter]);

  // Tính toán và cấu trúc lại dữ liệu nợ + phân nhóm tuổi nợ theo Khách hàng
  const customerDebts = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const scopedEmployeeId = getScopedEmployeeFilter(currentUser, 'debt');

    const partnersMap: Record<string, {
      id: string;
      name: string;
      assigned_user_id: string;
      sale_name: string;
      facility_name: string;
      paymentTermLabel: string;
      totalAmount: number;
      amountPaid: number;
      remainingDebt: number;
      inTerm: number;
      overdue1to7: number;
      overdue8to30: number;
      overdueOver30: number;
      orderCount: number;
      orders: OrderDebtDetail[];
    }> = {};

    filteredByTimeSalesOrders.forEach(order => {
      const customer = order.customer;
      if (!customer) return;

      if (scopedEmployeeId !== undefined && String(customer.assigned_user_id) !== String(scopedEmployeeId)) {
        return;
      }

      const customerId = customer.id;
      const totalAmount = Number(order.calculated_total) || 0;
      const amountPaid = Number(order.calculated_paid) || 0;
      const remainingDebt = Number(order.calculated_remaining) || 0;

      if (remainingDebt <= 0) return;

      let dueDays = Number(customer.payment_due_days) || 0;
      if (dueDays <= 0 && customer.payment_term) {
        const parsed = parseInt(String(customer.payment_term).replace(/\D/g, ''), 10);
        if (!isNaN(parsed) && parsed > 0) dueDays = parsed;
      }
      const orderDate = new Date(order.order_date);
      orderDate.setHours(0, 0, 0, 0);
      const dueDate = new Date(orderDate);
      dueDate.setDate(dueDate.getDate() + dueDays);
      const daysOverdue = Math.floor((today.getTime() - dueDate.getTime()) / (1000 * 60 * 60 * 24));

      // Tìm tên Sale phụ trách
      const saleUser = users.find(u => String(u.id) === String(customer.assigned_user_id));
      const saleName = saleUser ? saleUser.full_name : 'Chưa gán';

      const orderDebt: OrderDebtDetail = {
        id: order.id,
        code: order.code,
        order_date: order.order_date,
        total_amount: totalAmount,
        amount_paid: amountPaid,
        remaining_debt: remainingDebt,
      };

      if (!partnersMap[customerId]) {
        partnersMap[customerId] = {
          id: customerId,
          name: customer.name,
          assigned_user_id: customer.assigned_user_id ? String(customer.assigned_user_id) : '',
          sale_name: saleName,
          facility_name: order.vgvina_facilities?.name || 'Chưa gán',
          paymentTermLabel: dueDays > 0 ? `${dueDays} ngày` : (customer.payment_term || 'Thanh toán ngay'),
          totalAmount: 0,
          amountPaid: 0,
          remainingDebt: 0,
          inTerm: 0,
          overdue1to7: 0,
          overdue8to30: 0,
          overdueOver30: 0,
          orderCount: 0,
          orders: []
        };
      }

      const item = partnersMap[customerId];
      item.totalAmount += totalAmount;
      item.amountPaid += amountPaid;
      item.remainingDebt += remainingDebt;
      if (daysOverdue <= 0) {
        item.inTerm += remainingDebt;
      } else if (daysOverdue <= 7) {
        item.overdue1to7 += remainingDebt;
      } else if (daysOverdue <= 30) {
        item.overdue8to30 += remainingDebt;
      } else {
        item.overdueOver30 += remainingDebt;
      }
      item.orderCount += 1;
      item.orders.push(orderDebt);
    });

    return Object.values(partnersMap);
  }, [filteredByTimeSalesOrders, users, currentUser]);

  // Bộ lọc dữ liệu Khách hàng
  const filteredCustomerDebts = useMemo(() => {
    let result = customerDebts.filter(item => {
      // 1. Lọc theo search term
      const matchesSearch = item.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                            item.sale_name.toLowerCase().includes(searchTerm.toLowerCase());
      
      // 2. Lọc theo Sale phụ trách
      const matchesSale = !selectedSaleId || item.assigned_user_id === selectedSaleId;

      return matchesSearch && matchesSale;
    });

    // Sắp xếp
    if (sortConfig) {
      result.sort((a: any, b: any) => {
        const aVal = a[sortConfig.key];
        const bVal = b[sortConfig.key];
        if (typeof aVal === 'string' && typeof bVal === 'string') {
          return sortConfig.direction === 'ascending' ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
        }
        if (aVal < bVal) return sortConfig.direction === 'ascending' ? -1 : 1;
        if (aVal > bVal) return sortConfig.direction === 'ascending' ? 1 : -1;
        return 0;
      });
    }

    return result;
  }, [customerDebts, searchTerm, selectedSaleId, sortConfig]);

  // Tổng hợp dữ liệu nợ theo nhân viên Sale
  const saleDebtsSummary = useMemo(() => {
    const saleMap: Record<string, {
      sale_name: string;
      totalAmount: number;
      amountPaid: number;
      remainingDebt: number;
      inTerm: number;
      overdue1to7: number;
      overdue8to30: number;
      overdueOver30: number;
      customerCount: number;
      orderCount: number;
    }> = {};

    customerDebts.forEach(cust => {
      const saleName = cust.sale_name;
      if (!saleMap[saleName]) {
        saleMap[saleName] = {
          sale_name: saleName,
          totalAmount: 0,
          amountPaid: 0,
          remainingDebt: 0,
          inTerm: 0,
          overdue1to7: 0,
          overdue8to30: 0,
          overdueOver30: 0,
          customerCount: 0,
          orderCount: 0,
        };
      }

      const item = saleMap[saleName];
      item.totalAmount += cust.totalAmount;
      item.amountPaid += cust.amountPaid;
      item.remainingDebt += cust.remainingDebt;
      item.inTerm += cust.inTerm;
      item.overdue1to7 += cust.overdue1to7;
      item.overdue8to30 += cust.overdue8to30;
      item.overdueOver30 += cust.overdueOver30;
      item.customerCount += 1;
      item.orderCount += cust.orderCount;
    });

    return Object.values(saleMap);
  }, [customerDebts]);

  // Bộ lọc dữ liệu Sale
  const filteredSaleDebts = useMemo(() => {
    let result = saleDebtsSummary.filter(item => 
      item.sale_name.toLowerCase().includes(searchTerm.toLowerCase())
    );

    // Sắp xếp mặc định theo nợ quản lý giảm dần
    result.sort((a, b) => b.remainingDebt - a.remainingDebt);
    return result;
  }, [saleDebtsSummary, searchTerm]);

  // Tổng số liệu báo cáo
  const totals = useMemo(() => {
    return filteredCustomerDebts.reduce((acc, curr) => ({
      totalAmount: acc.totalAmount + curr.totalAmount,
      amountPaid: acc.amountPaid + curr.amountPaid,
      remainingDebt: acc.remainingDebt + curr.remainingDebt,
      customerCount: acc.customerCount + 1,
      orderCount: acc.orderCount + curr.orderCount,
    }), { totalAmount: 0, amountPaid: 0, remainingDebt: 0, customerCount: 0, orderCount: 0 });
  }, [filteredCustomerDebts]);

  // Phân trang cho danh sách Khách hàng
  const totalPages = Math.ceil(filteredCustomerDebts.length / itemsPerPage);
  const paginatedCustomerDebts = filteredCustomerDebts.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const requestSort = (key: string) => {
    let direction: 'ascending' | 'descending' = 'ascending';
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'ascending') {
      direction = 'descending';
    }
    setSortConfig({ key, direction });
  };

  const handleExportExcel = async () => {
    const exportCustData = filteredCustomerDebts.map((item, index) => ({
      'STT': index + 1,
      'Mã khách hàng': item.id.substring(0, 8).toUpperCase(),
      'Tên khách hàng': item.name,
      'Sale phụ trách': item.sale_name,
      'Kỳ hạn thanh toán': item.paymentTermLabel,
      'Tổng nợ': item.remainingDebt,
      'Trong hạn': item.inTerm,
      'Quá hạn 1-7 ngày': item.overdue1to7,
      'Quá hạn 8-30 ngày': item.overdue8to30,
      'Quá hạn >30 ngày': item.overdueOver30,
      'Tổng tiền đơn': item.totalAmount,
      'Đã thanh toán': item.amountPaid,
      'Số đơn nợ': item.orderCount,
      'Chi nhánh': item.facility_name
    }));

    const exportSaleData = filteredSaleDebts.map((item, index) => ({
      'STT': index + 1,
      'Nhân viên Sale': item.sale_name,
      'Số khách hàng nợ': item.customerCount,
      'Số đơn nợ': item.orderCount,
      'Tổng nợ quản lý': item.remainingDebt,
      'Trong hạn': item.inTerm,
      'Quá hạn 1-7 ngày': item.overdue1to7,
      'Quá hạn 8-30 ngày': item.overdue8to30,
      'Quá hạn >30 ngày': item.overdueOver30,
    }));

    await excelUtils.exportDebtAgingReport(
      exportCustData, 
      exportSaleData, 
      `BaoCaoCongNo_${getTodayYYYYMMDD()}`,
      selectedBranch || 'Tất cả chi nhánh'
    );
    showNotification('Đang tải file Excel báo cáo công nợ...', 'success');
  };

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val);
  };

  return (
    <div className="flex flex-col h-full space-y-4">
      <FilterBar
        onSearch={setSearchTerm}
        onTimeFilterChange={handleTimeFilterChange}
        pageTitle="Báo cáo công nợ"
        backPath="/bao-cao"
        initialFilter="All time"
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard 
          title="Tổng nợ phải thu" 
          value={formatCurrency(totals.remainingDebt)} 
          icon={<ThuChiIcon />} 
          colorClass="bg-red-100 text-red-600 font-bold" 
        />
        <SummaryCard 
          title="Tổng tiền đơn nợ" 
          value={formatCurrency(totals.totalAmount)} 
          icon={<CongNoIcon />} 
          colorClass="bg-blue-100 text-blue-600 font-semibold" 
        />
        <SummaryCard 
          title="Đã thanh toán (phân bổ)" 
          value={formatCurrency(totals.amountPaid)} 
          icon={<DoiTacIcon />} 
          colorClass="bg-green-100 text-green-600 font-semibold" 
        />
        <SummaryCard 
          title="Khách hàng còn nợ" 
          value={`${totals.customerCount} Khách (${totals.orderCount} đơn)`} 
          icon={<DoiTacIcon />} 
          colorClass="bg-amber-100 text-amber-700 font-bold" 
        />
      </div>

      {/* Tabs & Filters */}
      <div className="bg-white rounded-lg shadow-sm p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        {/* Tabs */}
        <div className="flex bg-gray-100 p-1 rounded-lg self-start">
          <button 
            onClick={() => { setActiveTab('CUSTOMER'); setSearchTerm(''); }}
            className={`px-4 py-2 text-sm font-semibold rounded-md transition-colors ${activeTab === 'CUSTOMER' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}
          >
            📋 Theo khách hàng
          </button>
          {isManager && (
            <button 
              onClick={() => { setActiveTab('SALE'); setSearchTerm(''); }}
              className={`px-4 py-2 text-sm font-semibold rounded-md transition-colors ${activeTab === 'SALE' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}
            >
              👤 Theo nhân viên Sale
            </button>
          )}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap gap-3 items-center">
          <input
            type="text"
            placeholder={activeTab === 'CUSTOMER' ? 'Tìm khách hàng, Sale...' : 'Tìm nhân viên Sale...'}
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="px-3 py-2 border rounded-md text-sm outline-none focus:ring-1 focus:ring-blue-500 w-full sm:w-64"
          />

          {activeTab === 'CUSTOMER' && isManager && (
            <select
              value={selectedSaleId}
              onChange={e => setSelectedSaleId(e.target.value)}
              className="px-3 py-2 border rounded-md text-sm bg-white outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="">Tất cả nhân viên Sale</option>
              {users.map(u => (
                <option key={u.id} value={u.id}>{u.full_name}</option>
              ))}
            </select>
          )}

          <button 
            onClick={handleExportExcel}
            className="flex items-center gap-1.5 px-4 py-2 text-sm font-bold bg-green-600 text-white rounded-md hover:bg-green-700 transition-colors ml-auto sm:ml-0"
          >
            <ExportIcon className="w-4 h-4" /> Xuất Excel
          </button>
        </div>
      </div>

      {/* Main Table View */}
      {activeTab === 'CUSTOMER' ? (
        <div className="bg-white rounded-lg shadow-sm overflow-hidden flex flex-col flex-1">
          <div className="overflow-x-auto flex-1">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-xs text-gray-700 uppercase font-semibold">
                <tr>
                  <th className="px-6 py-3 text-left">STT</th>
                  {allColumns.filter(c => visibleColumns.includes(c.key)).map(col => {
                    const isRight = ['totalAmount', 'amountPaid', 'remainingDebt', 'orderCount'].includes(col.key);
                    return (
                      <th 
                        key={col.key} 
                        className={`px-6 py-3 cursor-pointer ${isRight ? 'text-right' : 'text-left'}`}
                        onClick={() => requestSort(col.key)}
                      >
                        <div className={`flex items-center ${isRight ? 'justify-end' : ''}`}>
                          {col.label}
                          <span className="ml-1 shrink-0">
                            {sortConfig?.key === col.key ? (
                              sortConfig.direction === 'ascending' ? <ArrowUpIcon className="h-3.5 w-3.5" /> : <ChevronDownIcon className="h-3.5 w-3.5" />
                            ) : (
                              <ArrowsUpDownIcon className="h-3.5 w-3.5 text-gray-300" />
                            )}
                          </span>
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {loading ? (
                  <tr>
                    <td colSpan={allColumns.length + 1} className="px-6 py-8 text-center text-gray-500 font-medium">Đang tải và đối soát dữ liệu công nợ...</td>
                  </tr>
                ) : paginatedCustomerDebts.length === 0 ? (
                  <tr>
                    <td colSpan={allColumns.length + 1} className="px-6 py-8 text-center text-gray-500 font-medium">Không tìm thấy khách hàng nào còn nợ trong kỳ lọc</td>
                  </tr>
                ) : (
                  paginatedCustomerDebts.map((item, idx) => (
                    <tr 
                      key={item.id} 
                      className="hover:bg-blue-50/40 transition-colors cursor-pointer"
                      onClick={() => setSelectedPartnerDetail({ name: item.name, orders: item.orders })}
                    >
                      <td className="px-6 py-4 text-left font-medium text-gray-500">
                        {(currentPage - 1) * itemsPerPage + idx + 1}
                      </td>
                      {visibleColumns.includes('name') && (
                        <td className="px-6 py-4 text-left font-semibold text-blue-600 hover:underline">
                          {item.name}
                        </td>
                      )}
                      {visibleColumns.includes('sale_name') && (
                        <td className="px-6 py-4 text-left">
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-blue-50 text-blue-800">
                            {item.sale_name}
                          </span>
                        </td>
                      )}
                      {visibleColumns.includes('totalAmount') && (
                        <td className="px-6 py-4 text-right font-medium text-gray-700 tabular-nums">
                          {formatCurrency(item.totalAmount)}
                        </td>
                      )}
                      {visibleColumns.includes('amountPaid') && (
                        <td className="px-6 py-4 text-right text-green-600 font-medium tabular-nums">
                          {formatCurrency(item.amountPaid)}
                        </td>
                      )}
                      {visibleColumns.includes('remainingDebt') && (
                        <td className="px-6 py-4 text-right font-bold text-red-600 tabular-nums">
                          {formatCurrency(item.remainingDebt)}
                        </td>
                      )}
                      {visibleColumns.includes('orderCount') && (
                        <td className="px-6 py-4 text-right font-semibold text-gray-800">
                          {item.orderCount} đơn
                        </td>
                      )}
                      {visibleColumns.includes('facility_name') && (
                        <td className="px-6 py-4 text-left font-medium text-gray-600">
                          {item.facility_name}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Tổng cộng footer */}
          <div className="px-6 py-4 border-t border-gray-100 flex justify-between items-center bg-gray-50 font-bold text-sm">
            <div className="text-gray-600">TỔNG CỘNG ({filteredCustomerDebts.length} khách nợ):</div>
            <div className="flex gap-4 sm:gap-6 flex-wrap justify-end">
              <div className="text-right text-gray-700">Tổng đơn: {formatCurrency(totals.totalAmount)}</div>
              <div className="text-right text-green-600">Đã thanh toán: {formatCurrency(totals.amountPaid)}</div>
              <div className="text-right text-red-600 font-extrabold text-base">Còn nợ: {formatCurrency(totals.remainingDebt)}</div>
            </div>
          </div>

          {/* Phân trang */}
          <div className="p-4 border-t border-gray-200">
            <Pagination
              currentPage={currentPage}
              totalPages={totalPages}
              onPageChange={setCurrentPage}
              itemsPerPage={itemsPerPage}
              onItemsPerPageChange={(v) => { setItemsPerPage(v); setCurrentPage(1); }}
              totalItems={filteredCustomerDebts.length}
            />
          </div>
        </div>
      ) : (
        // TAB: Tổng hợp theo nhân viên Sale
        <div className="bg-white rounded-lg shadow-sm overflow-hidden flex flex-col flex-1">
          <div className="overflow-x-auto flex-1">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-xs text-gray-700 uppercase font-semibold">
                <tr>
                  <th className="px-6 py-3 text-left">STT</th>
                  <th className="px-6 py-3 text-left">Nhân viên Sale</th>
                  <th className="px-6 py-3 text-center">Số khách nợ</th>
                  <th className="px-6 py-3 text-center">Số đơn nợ</th>
                  <th className="px-6 py-3 text-right">Tổng tiền đơn</th>
                  <th className="px-6 py-3 text-right text-green-600">Đã thanh toán</th>
                  <th className="px-6 py-3 text-right text-red-600">Còn nợ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-8 text-center text-gray-500 font-medium">Đang tải dữ liệu báo cáo...</td>
                  </tr>
                ) : filteredSaleDebts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-8 text-center text-gray-500 font-medium">Không có dữ liệu nợ theo Sale</td>
                  </tr>
                ) : (
                  filteredSaleDebts.map((item, idx) => (
                    <tr key={item.sale_name} className="hover:bg-gray-50 transition-colors">
                      <td className="px-6 py-4 text-left font-medium text-gray-500">{idx + 1}</td>
                      <td className="px-6 py-4 text-left font-semibold text-gray-800">{item.sale_name}</td>
                      <td className="px-6 py-4 text-center font-medium">{item.customerCount} KH</td>
                      <td className="px-6 py-4 text-center font-medium">{item.orderCount} đơn</td>
                      <td className="px-6 py-4 text-right font-medium text-gray-700 tabular-nums">{formatCurrency(item.totalAmount)}</td>
                      <td className="px-6 py-4 text-right font-semibold text-green-600 tabular-nums">{formatCurrency(item.amountPaid)}</td>
                      <td className="px-6 py-4 text-right font-bold text-red-600 tabular-nums">{formatCurrency(item.remainingDebt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="px-6 py-4 border-t border-gray-100 flex justify-between items-center bg-gray-50 font-bold text-sm">
            <div className="text-gray-600">TỔNG CỘNG:</div>
            <div className="flex gap-4 sm:gap-6 flex-wrap justify-end">
              <div className="text-right text-gray-700">Tổng đơn: {formatCurrency(totals.totalAmount)}</div>
              <div className="text-right text-green-600">Đã thanh toán: {formatCurrency(totals.amountPaid)}</div>
              <div className="text-right text-red-600 text-base">Còn nợ: {formatCurrency(totals.remainingDebt)}</div>
            </div>
          </div>
        </div>
      )}

      {/* Modal chi tiết hóa đơn nợ */}
      <CustomerDebtDetailModal
        isOpen={!!selectedPartnerDetail}
        onClose={() => setSelectedPartnerDetail(null)}
        partnerName={selectedPartnerDetail?.name || ''}
        orders={selectedPartnerDetail?.orders || []}
      />
    </div>
  );
};

export default DebtAgingReport;
