import { AuditLog } from '../../types';
import { supabase } from '../supabaseClient';
import { fetchAllRows } from '../utils/supabasePagination';

export const auditLogService = {
    async getAuditLogs(filters?: {
        user?: string;
        objectType?: string;
        action?: string;
        dateFrom?: string;
        dateTo?: string;
    }): Promise<AuditLog[]> {
        const hasDateOrObjectFilter = Boolean(
            filters && (filters.dateFrom || filters.dateTo || (filters.objectType && filters.objectType !== 'all') || (filters.user && filters.user !== 'all'))
        );
        const maxRows = hasDateOrObjectFilter ? 2000 : 500;

        const data = await fetchAllRows<any>(
            (from, to) => {
                let query = supabase
                    .from('vgvina_audit_logs')
                    .select(`
                        *,
                        user:vgvina_users(id, username, full_name)
                    `);

                if (filters) {
                    if (filters.objectType && filters.objectType !== 'all') {
                        query = query.eq('table_name', filters.objectType);
                    }
                    if (filters.action && filters.action !== 'all') {
                        query = query.eq('action', filters.action);
                    }
                    if (filters.user && filters.user !== 'all') {
                        const userId = Number(filters.user);
                        if (!isNaN(userId)) {
                            query = query.eq('user_id', userId);
                        }
                    }
                    if (filters.dateFrom) {
                        query = query.gte('created_at', `${filters.dateFrom}T00:00:00+07:00`);
                    }
                    if (filters.dateTo) {
                        query = query.lte('created_at', `${filters.dateTo}T23:59:59.999+07:00`);
                    }
                }

                return query
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);
            },
            1000,
            maxRows
        );

        // Transform to match AuditLog type
        return (data || []).map(log => ({
            id: log.id,
            tableName: log.table_name,
            recordId: log.record_id,
            action: log.action as 'CREATE' | 'UPDATE' | 'DELETE',
            oldValues: log.old_values,
            newValues: log.new_values,
            userId: log.user_id,
            userName: log.user?.username || log.user?.full_name || 'Unknown',
            timestamp: log.created_at
        }));
    },

    async getLogsByRecordId(tableName: string, recordId: string): Promise<AuditLog[]> {
        const data = await fetchAllRows<any>((from, to) =>
            supabase
                .from('vgvina_audit_logs')
                .select(`
                    *,
                    user:vgvina_users(id, username, full_name)
                `)
                .eq('table_name', tableName)
                .eq('record_id', recordId)
                .order('created_at', { ascending: false })
                .order('id', { ascending: false })
                .range(from, to)
        );

        return (data || []).map(log => ({
            id: log.id,
            tableName: log.table_name,
            recordId: log.record_id,
            action: log.action as 'CREATE' | 'UPDATE' | 'DELETE',
            oldValues: log.old_values,
            newValues: log.new_values,
            userId: log.user_id,
            userName: log.user?.username || log.user?.full_name || 'Unknown',
            timestamp: log.created_at
        }));
    },

    async createAuditLog(log: {
        tableName: string;
        recordId: string;
        action: 'CREATE' | 'UPDATE' | 'DELETE';
        oldValues?: any;
        newValues?: any;
        userId?: number;
    }) {
        const { error } = await supabase
            .from('vgvina_audit_logs')
            .insert({
                table_name: log.tableName,
                record_id: log.recordId,
                action: log.action,
                old_values: log.oldValues,
                new_values: log.newValues,
                user_id: log.userId
            });

        if (error) {
            console.error('Error creating audit log:', error);
            throw error;
        }
    }
};
