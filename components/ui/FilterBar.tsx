import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarIcon, ChevronDownIcon, SearchIcon, ChevronLeftIcon } from '../icons/Icons';
import { useNotification } from '../../contexts/NotificationContext';

import { formatDateToYYYYMMDD, getTimeFilterDateRange } from '../../src/utils/dateUtils';

interface FilterBarProps {
  onSearch?: (query: string) => void;
  onTimeFilterChange?: (filter: string, dates?: { from: Date; to: Date }) => void;
  pageTitle: string;
  backPath?: string;
  initialFilter?: string;
  hideSearch?: boolean;
  hideTimeFilter?: boolean;
}

const FilterBar: React.FC<FilterBarProps> = ({
  onSearch,
  onTimeFilterChange,
  pageTitle,
  backPath,
  initialFilter,
  hideSearch = false,
  hideTimeFilter = false,
}) => {
  const { showNotification } = useNotification();
  const navigate = useNavigate();
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [selectedTimeFilter, setSelectedTimeFilter] = useState(initialFilter || 'All time');
  const [isCustomRangeVisible, setIsCustomRangeVisible] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [customDates, setCustomDates] = useState<{ from: string, to: string }>({ from: '', to: '' });
  const [isMobileSearchVisible, setIsMobileSearchVisible] = useState(false);

  const showSearch = !hideSearch && Boolean(onSearch);
  const showTimeFilter = !hideTimeFilter && Boolean(onTimeFilterChange);


  const timeOptions = [
    'Hôm nay',
    'Hôm qua',
    'Tuần này',
    'Tháng này',
    'Tháng trước',
    'Quý này',
    'Quý trước',
    'Năm nay',
    'Năm trước',
    'All time',
    'Tùy chọn'
  ];

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const calculateDateRange = (option: string): { from: Date; to: Date } | undefined => {
    const { fromDate, toDate } = getTimeFilterDateRange(option);
    if (!fromDate || !toDate) return undefined;
    return { from: fromDate, to: toDate };
  };

  const handleTimeSelect = (option: string) => {
    setSelectedTimeFilter(option);
    setIsDropdownOpen(false);
    if (!onTimeFilterChange) return;
    if (option === 'Tùy chọn') {
      const today = formatDateToYYYYMMDD(new Date());
      setCustomDates({ from: today, to: today });
      setIsCustomRangeVisible(true);
    } else {
      setIsCustomRangeVisible(false);
      if (option === 'Tháng trước' || option === 'Quý trước' || option === 'Năm trước') {
        const range = calculateDateRange(option);
        onTimeFilterChange('Tùy chọn', range);
      } else {
        onTimeFilterChange(option);
      }
    }
  };

  const handleCustomDateApply = () => {
    if (!onTimeFilterChange) return;
    if (customDates.from && customDates.to) {
      const [fromY, fromM, fromD] = customDates.from.split('-').map(Number);
      const [toY, toM, toD] = customDates.to.split('-').map(Number);
      onTimeFilterChange('Tùy chọn', {
        from: new Date(fromY, fromM - 1, fromD, 0, 0, 0),
        to: new Date(toY, toM - 1, toD, 23, 59, 59, 999)
      });
      setIsCustomRangeVisible(false);
    } else {
      showNotification('Vui lòng chọn cả ngày bắt đầu và ngày kết thúc.', 'warning');
    }
  };

  const handleBack = (e: React.MouseEvent) => {
    e.preventDefault();
    if (window.history.state && window.history.state.idx > 0) {
      navigate(-1);
    } else if (backPath) {
      navigate(backPath);
    }
  };

  return (
    <div className="relative sticky top-[var(--header-height)] transition-all duration-300 bg-gray-100/95 backdrop-blur-sm py-3 z-20 mb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {backPath && (
            <button onClick={handleBack} className="p-2 rounded-full hover:bg-gray-200 transition-colors cursor-pointer flex-shrink-0" aria-label="Quay lại">
              <ChevronLeftIcon />
            </button>
          )}
          <h1 className="text-lg sm:text-xl md:text-2xl font-bold text-gray-800 truncate">{pageTitle}</h1>
        </div>
        {(showTimeFilter || showSearch) && (
          <div className="flex items-center gap-2 flex-shrink-0">
            {showTimeFilter && (
              <>
                {/* Nút lọc nhanh thời gian cho màn hình rộng (Wide Desktop >= 1536px) */}
                <div className="hidden 2xl:flex items-center space-x-1 bg-white p-1.5 rounded-lg border border-gray-300 shadow-sm">
                  {timeOptions.map((option) => (
                    <button
                      key={option}
                      onClick={(e) => {
                        e.preventDefault();
                        handleTimeSelect(option);
                      }}
                      className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-all duration-200 cursor-pointer whitespace-nowrap ${
                        selectedTimeFilter === option
                          ? 'bg-blue-600 text-white shadow-sm'
                          : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                      }`}
                    >
                      {option}
                    </button>
                  ))}
                </div>

                {/* Dropdown chọn thời gian gọn gàng cho Mobile, Tablet & Laptop (< 1536px) */}
                <div className="relative 2xl:hidden" ref={dropdownRef}>
                  <button
                    onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                    className="flex items-center justify-between w-36 sm:w-40 px-3 py-2 text-xs sm:text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md shadow-sm hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#0066cc]"
                  >
                    <span className="flex items-center truncate">
                      <CalendarIcon className="mr-1.5 flex-shrink-0" />
                      <span className="truncate">{selectedTimeFilter}</span>
                    </span>
                    <ChevronDownIcon className="ml-1 flex-shrink-0" />
                  </button>
                  {isDropdownOpen && (
                    <div className="absolute right-0 mt-2 w-48 bg-white border border-gray-200 rounded-md shadow-lg z-30 max-h-80 overflow-y-auto">
                      <ul className="py-1">
                        {timeOptions.map((option) => (
                          <li key={option}>
                            <a
                              href="#"
                              onClick={(e) => {
                                e.preventDefault();
                                handleTimeSelect(option);
                              }}
                              className={`block px-4 py-2 text-sm hover:bg-gray-100 font-medium ${
                                selectedTimeFilter === option ? 'bg-blue-50 text-[#0066cc]' : 'text-gray-700'
                              }`}
                            >
                              {option}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </>
            )}

            {showSearch && (
              <>
                {/* Desktop Search */}
                <div className="relative hidden md:block">
                  <input
                    type="text"
                    placeholder="Tìm kiếm..."
                    onChange={(e) => onSearch?.(e.target.value)}
                    className="w-52 lg:w-64 pl-10 pr-4 py-2 text-sm border border-gray-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#0066cc]"
                  />
                  <div className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none">
                    <SearchIcon />
                  </div>
                </div>
                {/* Mobile Search Icon */}
                <div className="relative md:hidden">
                  <button
                    onClick={() => setIsMobileSearchVisible(true)}
                    className="p-2 bg-white border border-gray-300 rounded-md shadow-sm"
                    aria-label="Tìm kiếm"
                  >
                    <SearchIcon />
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
      {showTimeFilter && isCustomRangeVisible && (
        <div className="mt-2 p-3 sm:p-4 bg-white border rounded-md shadow-sm flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-4 sm:justify-end">
          <div className="flex items-center gap-2">
            <label htmlFor="from-date" className="text-sm font-medium text-gray-700 w-8 sm:w-auto">Từ</label>
            <input type="date" id="from-date" value={customDates.from} onChange={e => setCustomDates({ ...customDates, from: e.target.value })} className="flex-1 sm:w-40 px-3 py-1.5 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-1 focus:ring-[#0066cc]" />
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="to-date" className="text-sm font-medium text-gray-700 w-8 sm:w-auto">Đến</label>
            <input type="date" id="to-date" value={customDates.to} onChange={e => setCustomDates({ ...customDates, to: e.target.value })} className="flex-1 sm:w-40 px-3 py-1.5 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-1 focus:ring-[#0066cc]" />
          </div>
          <button
            onClick={handleCustomDateApply}
            className="w-full sm:w-auto px-4 py-2 sm:py-1.5 text-sm font-medium text-white bg-[#0066cc] rounded-md hover:bg-[#0052a3] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#0066cc]"
          >
            Áp dụng
          </button>
        </div>
      )}
      {/* Mobile Search Input Overlay */}
      {showSearch && isMobileSearchVisible && (
        <div className="absolute inset-0 bg-gray-100 p-2 z-10 flex items-center gap-2">
          <div className="relative flex-grow">
            <input
              type="text"
              placeholder="Tìm kiếm..."
              onChange={(e) => onSearch?.(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0066cc]"
              autoFocus
            />
            <div className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none">
              <SearchIcon />
            </div>
          </div>
          <button
            onClick={() => {
              onSearch?.('');
              setIsMobileSearchVisible(false);
            }}
            className="text-sm font-medium text-gray-700 px-3"
          >
            Hủy
          </button>
        </div>
      )}
    </div>
  );
};

export default FilterBar;