import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import FilterBar from '../components/ui/FilterBar';
import SummaryCard from '../components/ui/SummaryCard';
import Pagination from '../components/ui/Pagination';
import { TableActions } from '../components/ui/TableActions';
import VoucherModal from '../components/modals/VoucherModal';
import PrintVoucherTemplate from '../components/print/PrintVoucherTemplate';
import { Page, ScrappingVoucher } from '../types';
import { orderService } from '../src/services/orderService';
import { useBranch } from '../contexts/BranchContext';
import { DeleteIcon, PlusIcon, ExportIcon, EditIcon, ArrowsUpDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from '../components/icons/Icons';
import { useNotification } from '../contexts/NotificationContext';
import { formatDate, getTimeFilterDateRange, isDateInFilterRange, getTodayYYYYMMDD } from '../src/utils/dateUtils';
import { isManagerUser, getScopedEmployeeFilter, resolveScopedFacilityId } from '../src/utils/rbac';
import { RecordHistoryModal } from '../components/modals/RecordHistoryModal';

// Confirmation Modal
const ConfirmationModal = ({ isOpen, onClose, onConfirm, title, message }: { isOpen: boolean, onClose: () => void, onConfirm: () => void, title: string, message: string }) => {
    useEffect(() => {
        const handleEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        if (isOpen) window.addEventListener('keydown', handleEsc);
        return () => window.removeEventListener('keydown', handleEsc);
    }, [isOpen, onClose]);

    if (!isOpen) return null;
    return (
        <div className="fixed inset-0 bg-black bg-opacity-60 z-[60] flex justify-center items-center p-4" onClick={onClose}>
            <div className="bg-white rounded-lg shadow-xl w-full max-w-md" onClick={e => e.stopPropagation()}>
                <div className="p-6">
                    <h3 className="text-lg font-bold text-gray-900">{title}</h3>
                    <p className="mt-2 text-sm text-gray-600">{message}</p>
                </div>
                <div className="border-t p-4 flex justify-end bg-gray-50 rounded-b-lg space-x-3">
                    <button onClick={onClose} className="px-4 py-2 text-sm font-medium bg-white text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50">Hủy</button>
                    <button onClick={onConfirm} className="px-4 py-2 text-sm font-medium bg-red-600 text-white rounded-md hover:bg-red-700">Xác nhận</button>
                </div>
            </div>
        </div>
    );
};

// Detail Modal
const DetailModal = ({ item, onClose, onDeleteClick, canDelete }: { item: ScrappingVoucher | null, onClose: () => void, onDeleteClick: (item: ScrappingVoucher) => void, canDelete: boolean }) => {
    const { showNotification } = useNotification();
    const { currentUser } = useBranch();
    const [showHistory, setShowHistory] = useState(false);
    const [isPrinting, setIsPrinting] = useState(false);

    const isAdmin = isManagerUser(currentUser);

    useEffect(() => {
        const handleEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        if (item) window.addEventListener('keydown', handleEsc);
        return () => window.removeEventListener('keydown', handleEsc);
    }, [item, onClose]);

    useEffect(() => {
        if (isPrinting) {
            const timer = setTimeout(() => {
                window.print();
                setIsPrinting(false);
            }, 500);
            return () => clearTimeout(timer);
        }
    }, [isPrinting]);

    const getPrintData = () => {
        return {
            code: item?.code,
            date: item?.scrapping_date,
            items: (item?.items || []).map(i => ({
                sku: i.product?.sku || '',
                name: i.product?.name || '',
                unit: i.product?.unit || '',
                quantity: Number(i.quantity) || 0,
                price: (Number(i.quantity) || 0) > 0 ? (Number(i.value) || 0) / Number(i.quantity) : 0,
                total: Number(i.value) || 0,
                notes: i.notes
            })),
            reason: item?.reason,
            summary: {
                total: Number(item?.total_value) || 0
            }
        };
    };

    if (!item) return null;

    const handleExport = async () => {
        if (!item) return;
        try {
            const { excelUtils } = await import('../src/utils/excelUtils');
            const rows = (item.items || []).map((i, idx) => ({
                'STT': idx + 1,
                'Mã phiếu': item.code,
                'Ngày hủy': formatDate(item.scrapping_date),
                'Sản phẩm': i.product?.name || '',
                'Số lượng': i.quantity,
                'Giá trị': i.value,
                'Lý do': item.reason,
                'Ghi chú': i.notes || ''
            }));
            excelUtils.exportToExcel(rows, `PhieuHuyHang_${item.code}`, 'PhieuHuyHang');
            showNotification(`Đã xuất phiếu ${item.code} ra file Excel.`, 'success');
        } catch (err: any) {
            showNotification('Lỗi xuất file Excel: ' + err.message, 'error');
        }
    };

    return (
        <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex justify-center items-center p-4" onClick={onClose}>
            <div className="bg-white rounded-lg shadow-xl w-full max-w-3xl" onClick={e => e.stopPropagation()}>
                <div className="flex justify-between items-center border-b p-4">
                    <h3 className="text-lg font-semibold text-gray-800">Chi tiết phiếu hủy hàng</h3>
                    <button onClick={onClose} className="text-gray-500 hover:text-gray-800 text-2xl leading-none">&times;</button>
                </div>
                <div className="p-6 max-h-[70vh] overflow-y-auto">
                    <div className="space-y-3 mb-4">
                        <div className="grid grid-cols-3 gap-4 text-sm"><p className="text-gray-500">Mã phiếu:</p><p className="font-medium col-span-2">{item.code}</p></div>
                        <div className="grid grid-cols-3 gap-4 text-sm"><p className="text-gray-500">Ngày hủy:</p><p className="col-span-2">{formatDate(item.scrapping_date)}</p></div>
                        <div className="grid grid-cols-3 gap-4 text-sm"><p className="text-gray-500">Người tạo:</p><p className="font-medium col-span-2">{item.creator_user || 'Hệ thống'}</p></div>
                        <div className="grid grid-cols-3 gap-4 text-sm"><p className="text-gray-500">Lý do:</p><p className="col-span-2">{item.reason}</p></div>
                        <div className="grid grid-cols-3 gap-4 text-sm"><p className="text-gray-500">Tổng giá trị:</p><p className="font-semibold text-red-600 col-span-2 text-right tabular-nums">{(Number(item.total_value) || 0).toLocaleString('vi-VN')} ₫</p></div>
                    </div>
                    <div className="pt-4 border-t"><h4 className="font-semibold mb-2">Chi tiết sản phẩm hủy</h4>
                        <table className="w-full text-sm">
                            <thead className="bg-gray-50"><tr><th className="p-2 text-left">Sản phẩm</th><th className="p-2 text-right">Số lượng</th><th className="p-2 text-right">Giá trị</th><th className="p-2 text-left">Ghi chú</th></tr></thead>
                            <tbody>{(item.items || []).map(i => <tr key={i.id} className="border-b"><td className="p-2">{i.product?.name || ''}</td><td className="p-2 text-right tabular-nums">{i.quantity}</td><td className="p-2 text-right tabular-nums">{(Number(i.value) || 0).toLocaleString('vi-VN')}</td><td className="p-2">{i.notes}</td></tr>)}</tbody>
                        </table>
                    </div>
                </div>
                <div className="border-t p-3 sm:p-4 flex flex-wrap justify-end items-center bg-gray-50 rounded-b-lg gap-2">
                    {isAdmin && (
                        <button 
                            onClick={() => setShowHistory(true)} 
                            className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-white text-gray-800 border border-gray-300 rounded-lg hover:bg-gray-50 mr-auto whitespace-nowrap"
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4 text-gray-500">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                            </svg>
                            Lịch sử
                        </button>
                    )}
                    <button onClick={() => setIsPrinting(true)} className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-[#0066cc] text-white rounded-lg hover:bg-[#0052a3] whitespace-nowrap">
                        In phiếu
                    </button>
                    <button onClick={handleExport} className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-green-100 text-green-700 border border-green-200 rounded-lg hover:bg-green-200 whitespace-nowrap">
                        <ExportIcon className="w-4 h-4" /> Xuất file
                    </button>
                    {canDelete && (
                        <button onClick={() => onDeleteClick(item)} className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-white text-red-600 border border-red-200 rounded-lg hover:bg-red-50 whitespace-nowrap"><DeleteIcon className="w-4 h-4" /> Xóa</button>
                    )}
                    <button onClick={onClose} className="px-4 py-2 text-sm font-medium bg-gray-200 text-gray-800 rounded-lg hover:bg-gray-300 whitespace-nowrap">Đóng</button>
                </div>
            </div>
            {isPrinting && createPortal(
                <div id="print-section" className="hidden print:block bg-white p-0 m-0 z-[100]">
                    <PrintVoucherTemplate voucherType="scrapping-voucher" data={getPrintData()} />
                </div>,
                document.body
            )}
            {showHistory && (
                <RecordHistoryModal
                    isOpen={showHistory}
                    onClose={() => setShowHistory(false)}
                    tableName="vgvina_scrapping_vouchers"
                    recordId={String(item.id)}
                    recordCode={item.code}
                />
            )}
        </div>
    );
};

const allColumns = [
    { key: 'scrapping_date', label: 'Ngày hủy' },
    { key: 'code', label: 'Mã phiếu' },
    { key: 'total_value', label: 'Giá trị hủy' },
    { key: 'reason', label: 'Lý do' },
    { key: 'creator_user', label: 'Người tạo' },
];

const ReportScrapping: React.FC = () => {
    const { showNotification } = useNotification();
    const { selectedFacilityId, currentUser, can } = useBranch();
    const [vouchers, setVouchers] = useState<ScrappingVoucher[]>([]);
    const [loading, setLoading] = useState(true);
    const [currentPage, setCurrentPage] = useState(1);
    const [itemsPerPage, setItemsPerPage] = useState(30);
    const [searchTerm, setSearchTerm] = useState('');
    const [modalItem, setModalItem] = useState<ScrappingVoucher | null>(null);
    const [itemToDelete, setItemToDelete] = useState<ScrappingVoucher | null>(null);
    const [voucherModal, setVoucherModal] = useState({ isOpen: false, type: '' });
    const [sortConfig, setSortConfig] = useState<{ key: string; direction: 'ascending' | 'descending' } | null>(null);
    const [visibleColumns, setVisibleColumns] = useState(["scrapping_date", "code", "total_value", "reason", "creator_user"]);
    const [timeFilter, setTimeFilter] = useState<{ filter: string; dates?: { from: Date; to: Date } }>({ filter: 'All time' });

    const location = useLocation();
    const searchParams = new URLSearchParams(location.search);
    const actionParam = searchParams.get('action');
    const voucherIdParam = searchParams.get('voucherId');

    useEffect(() => {
        fetchVouchers();
    }, [selectedFacilityId, currentUser]);

    const fetchVouchers = async () => {
        try {
            setLoading(true);
            const employeeIdFilter = getScopedEmployeeFilter(currentUser, 'warehouse');
            const scopedFacility = resolveScopedFacilityId(selectedFacilityId, currentUser);
            const data = await orderService.getScrappingVouchers(scopedFacility, employeeIdFilter);
            setVouchers(data as any[]);

            if (actionParam === 'view' && voucherIdParam) {
                const itemToView = data.find((v: any) => String(v.id) === voucherIdParam);
                if (itemToView) {
                    setModalItem(itemToView as any);
                }
            }
        } catch (error) {
            console.error("Failed to fetch scrapping vouchers", error);
        } finally {
            setLoading(false);
        }
    };

    const handleTimeFilterChange = (filter: string, dates?: { from: Date; to: Date }) => {
        setTimeFilter({ filter, dates });
        setCurrentPage(1);
    };

    const requestSort = (key: string) => {
        let direction: 'ascending' | 'descending' = 'ascending';
        if (sortConfig && sortConfig.key === key && sortConfig.direction === 'ascending') {
            direction = 'descending';
        }
        setSortConfig({ key, direction });
    };

    const sortedData = useMemo(() => {
        let sortableItems = [...vouchers];

        // Time filtering (VN local calendar)
        const range = getTimeFilterDateRange(timeFilter.filter, timeFilter.dates);
        if (range.fromDate || range.toDate) {
            sortableItems = sortableItems.filter(item => isDateInFilterRange(item.scrapping_date, range));
        }

        // Search filtering
        const term = searchTerm.toLowerCase();
        sortableItems = sortableItems.filter(item =>
            (item.code || '').toLowerCase().includes(term) ||
            (item.reason || '').toLowerCase().includes(term) ||
            (item.creator_user || '').toLowerCase().includes(term)
        );

        if (sortConfig) {
            sortableItems.sort((a, b) => {
                const aValue = (a as any)[sortConfig.key];
                const bValue = (b as any)[sortConfig.key];
                if (typeof aValue === 'string' && typeof bValue === 'string') {
                    return sortConfig.direction === 'ascending' ? aValue.localeCompare(bValue) : bValue.localeCompare(aValue);
                }
                if (typeof aValue === 'number' && typeof bValue === 'number') {
                    return sortConfig.direction === 'ascending' ? aValue - bValue : bValue - aValue;
                }
                return 0;
            });
        }
        return sortableItems;
    }, [searchTerm, sortConfig, timeFilter, vouchers]);

    const totalCount = sortedData.length;
    const totalValue = sortedData.reduce((sum, item) => sum + (item.total_value || 0), 0);
    const totalQuantity = sortedData.reduce((sum, v) => sum + (v.items || []).reduce((itemSum, i) => itemSum + (Number(i.quantity) || 0), 0), 0);

    const totalPages = Math.ceil(sortedData.length / itemsPerPage);
    const paginatedData = sortedData.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

    const handleDeleteClick = (item: ScrappingVoucher) => setItemToDelete(item);
    const handleConfirmDelete = async () => {
        if (!itemToDelete) return;
        try {
            await orderService.deleteScrappingVoucher(itemToDelete.id);
            showNotification(`Đã xóa phiếu hủy "${itemToDelete.code}" và hoàn lại tồn kho.`, 'success');
            await fetchVouchers();
        } catch (error: any) {
            console.error('Failed to delete scrapping voucher:', error);
            showNotification('Lỗi khi xóa phiếu hủy: ' + (error?.message || 'Không xác định'), 'error');
        } finally {
            setItemToDelete(null);
            setModalItem(null);
        }
    };

    const handleExportAll = async () => {
        if (sortedData.length === 0) {
            showNotification('Không có dữ liệu để xuất.', 'warning');
            return;
        }
        try {
            const { excelUtils } = await import('../src/utils/excelUtils');
            const rows = sortedData.map((item, idx) => ({
                'STT': idx + 1,
                'Ngày hủy': formatDate(item.scrapping_date),
                'Mã phiếu': item.code,
                'Giá trị hủy': item.total_value || 0,
                'Lý do': item.reason,
                'Người tạo': item.creator_user || ''
            }));
            excelUtils.exportToExcel(rows, `BaoCaoHuyHang_${getTodayYYYYMMDD()}`, 'HuyHang');
            showNotification('Đang tải xuống file Excel báo cáo hủy hàng...', 'success');
        } catch (err: any) {
            showNotification('Lỗi xuất file Excel: ' + err.message, 'error');
        }
    };

    const renderCell = (item: ScrappingVoucher, columnKey: string) => {
        switch (columnKey) {
            case 'code': return <span className="font-medium text-gray-900">{item.code}</span>;
            case 'total_value': return <div className="font-medium text-red-600 text-right tabular-nums">{(Number(item.total_value) || 0).toLocaleString('vi-VN')} ₫</div>;
            case 'scrapping_date': return formatDate(item.scrapping_date);
            case 'creator_user': return item.creator_user || 'Hệ thống';
            default: const value = item[columnKey as keyof ScrappingVoucher]; return value !== null && value !== undefined ? String(value) : '';
        }
    };

    return (
        <>
            <FilterBar onSearch={setSearchTerm} onTimeFilterChange={handleTimeFilterChange} pageTitle={Page.HuyHang} backPath="/bao-cao" />

            {/* Desktop Summary Cards */}
            <div className="hidden md:flex md:space-x-4">
                <SummaryCard title="Tổng số phiếu" value={String(totalCount)} icon={<div className="w-6 h-6 text-blue-600"><PlusIcon /></div>} colorClass="bg-blue-100" />
                <SummaryCard title="Tổng số lượng" value={String(totalQuantity)} icon={<div className="w-6 h-6 text-orange-600"><PlusIcon /></div>} colorClass="bg-orange-100" />
                <SummaryCard title="Tổng giá trị hủy" value={totalValue.toLocaleString('vi-VN') + ' ₫'} icon={<div className="w-6 h-6 text-red-600"><PlusIcon /></div>} colorClass="bg-red-100" />
            </div>

            {/* Mobile Summary Cards */}
            <div className="md:hidden grid grid-cols-2 gap-4">
                <div className="bg-white p-3 rounded-lg shadow-sm">
                    <p className="text-xs font-medium text-gray-500">Tổng phiếu</p>
                    <p className="text-base font-bold text-blue-600 mt-1">{totalCount}</p>
                </div>
                <div className="bg-white p-3 rounded-lg shadow-sm">
                    <p className="text-xs font-medium text-gray-500">Tổng giá trị</p>
                    <p className="text-base font-bold text-red-600 mt-1">{(totalValue / 1000000).toFixed(1)}Tr</p>
                </div>
            </div>

            <TableActions
                onSearch={setSearchTerm} searchPlaceholder="Tìm theo mã phiếu, người tạo..."
                primaryActions={[
                    ...(can('inventory', 'create') ? [{ label: 'Tạo phiếu hủy hàng', icon: <PlusIcon />, onClick: () => setVoucherModal({ isOpen: true, type: 'scrapping-voucher' }) }] : []),
                    { label: 'Xuất file', icon: <ExportIcon />, onClick: handleExportAll, variant: 'secondary' },
                ]}
                columns={allColumns} visibleColumns={visibleColumns} onVisibleColumnsChange={setVisibleColumns}
            />

            {/* Desktop Table */}
            <div className="hidden md:block bg-white rounded-lg shadow-sm overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead className="text-xs text-gray-700 bg-gray-50">
                            <tr>{allColumns.filter(c => visibleColumns.includes(c.key)).map(col => {
                                const isNumeric = ['total_value'].includes(col.key);
                                return (
                                    <th key={col.key} scope="col" className={`px-6 py-3 cursor-pointer ${isNumeric ? 'text-right' : 'text-left'}`} onClick={() => requestSort(col.key)}>
                                        <div className={`flex items-center ${isNumeric ? 'justify-end' : ''}`}>{col.label}
                                            <span className="ml-1.5">{sortConfig?.key === col.key ? (sortConfig.direction === 'ascending' ? <ArrowUpIcon className="h-4 w-4" /> : <ChevronDownIcon className="h-4 w-4 ml-0" />) : (<ArrowsUpDownIcon className="h-4 w-4 text-gray-300" />)}</span>
                                        </div>
                                    </th>
                                );
                            })}
                            </tr>
                        </thead>
                        <tbody>
                            {paginatedData.map((item) => (
                                <tr key={item.id} className="bg-white border-b hover:bg-gray-50 cursor-pointer" onClick={() => setModalItem(item)}>
                                    {allColumns.filter(c => visibleColumns.includes(c.key)).map(col => <td key={col.key} className="px-6 py-4">{renderCell(item, col.key)}</td>)}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {paginatedData.length > 0 &&
                    <div className="p-4">
                        <Pagination currentPage={currentPage} totalPages={totalPages} onPageChange={setCurrentPage} itemsPerPage={itemsPerPage} onItemsPerPageChange={setItemsPerPage} totalItems={sortedData.length} />
                    </div>
                }
            </div>

            {/* Mobile Card List */}
            <div className="md:hidden mt-4 space-y-3">
                {paginatedData.map((item) => (
                    <div
                        key={item.id}
                        className="bg-white p-3 rounded-lg shadow-sm cursor-pointer hover:bg-gray-50 transition-colors"
                        onClick={() => setModalItem(item)}
                    >
                        <div className="flex justify-between items-start text-sm">
                            <div className="pr-2">
                                <p className="font-semibold text-gray-800 leading-tight">{item.code}</p>
                                <p className="text-xs text-gray-500 mt-0.5">{item.creator_user || 'Hệ thống'}</p>
                            </div>
                            <div className="text-right">
                                <p className="font-bold whitespace-nowrap text-red-600">
                                    - {(Number(item.total_value) || 0).toLocaleString('vi-VN')} ₫
                                </p>
                                <p className="text-xs text-gray-500 mt-1">{item.reason}</p>
                            </div>
                        </div>
                        <div className="flex justify-between items-center mt-1">
                            <p className="text-xs text-gray-500">{item.facility_name}</p>
                            <p className="text-xs text-gray-400">{formatDate(item.scrapping_date)}</p>
                        </div>
                    </div>
                ))}
            </div>

            {/* Mobile Pagination */}
            <div className="md:hidden mt-4 flex justify-center">
                <Pagination
                    currentPage={currentPage}
                    totalPages={totalPages}
                    onPageChange={setCurrentPage}
                    itemsPerPage={itemsPerPage}
                    onItemsPerPageChange={(val) => { setItemsPerPage(val); setCurrentPage(1); }}
                    totalItems={sortedData.length}
                    prevButtonContent={<ChevronLeftIcon />}
                    nextButtonContent={<ChevronRightIcon />}
                />
            </div>

            <DetailModal item={modalItem} onClose={() => setModalItem(null)} onDeleteClick={handleDeleteClick} canDelete={can('inventory', 'delete')} />
            <ConfirmationModal isOpen={!!itemToDelete} onClose={() => setItemToDelete(null)} onConfirm={handleConfirmDelete} title="Xác nhận Xóa Phiếu Hủy" message={`Bạn có chắc chắn muốn xóa phiếu "${itemToDelete?.code}"?`} />
            <VoucherModal
                isOpen={voucherModal.isOpen}
                voucherType={voucherModal.type}
                onClose={() => {
                    setVoucherModal({ isOpen: false, type: '' });
                    fetchVouchers();
                }}
            />
        </>
    );
};

export default ReportScrapping;