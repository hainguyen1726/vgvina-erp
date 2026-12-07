const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function fetchAllRows<T>(
    queryFactory: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
    pageSize: number = 1000,
    maxRows?: number
): Promise<T[]> {
    const all: T[] = [];
    let from = 0;

    while (true) {
        const remaining = maxRows !== undefined ? maxRows - all.length : pageSize;
        if (remaining <= 0) break;

        const currentBatchSize = Math.min(pageSize, remaining);
        const to = from + currentBatchSize - 1;
        const { data, error } = await queryFactory(from, to);
        if (error) throw error;

        const batch = data || [];
        all.push(...batch);

        if (batch.length < currentBatchSize) break;
        from += currentBatchSize;
    }

    return all;
}

export async function fetchInChunks<T, K = string>(
    values: readonly K[],
    fetcher: (chunk: K[]) => Promise<T[]>,
    chunkSize: number = 150
): Promise<T[]> {
    if (!values || values.length === 0) return [];
    const uniqueValues = Array.from(
        new Set(
            values.filter((v) => v !== null && v !== undefined && String(v).trim() !== '' && String(v) !== 'undefined' && String(v) !== 'null')
        )
    );
    if (uniqueValues.length === 0) return [];

    const results: T[] = [];
    for (let i = 0; i < uniqueValues.length; i += chunkSize) {
        const chunk = uniqueValues.slice(i, i + chunkSize);
        const chunkRows = await fetcher(chunk);
        if (chunkRows && chunkRows.length > 0) {
            results.push(...chunkRows);
        }
    }
    return results;
}

export function toNullableUuid(id?: unknown): string | null {
    if (typeof id !== 'string') return null;
    const trimmed = id.trim();
    if (!trimmed || !UUID_REGEX.test(trimmed)) return null;
    return trimmed;
}

export function toNullableBigIntId(id?: unknown): number | null {
    if (typeof id === 'number') {
        return Number.isInteger(id) && id > 0 ? id : null;
    }
    if (typeof id === 'string') {
        const trimmed = id.trim();
        if (!/^\d+$/.test(trimmed)) return null;
        const parsed = Number(trimmed);
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    }
    return null;
}

export function toBigIntIdArray(ids?: readonly unknown[] | null): number[] {
    if (!Array.isArray(ids)) return [];
    const seen = new Set<number>();
    for (const raw of ids) {
        const parsed = toNullableBigIntId(raw);
        if (parsed !== null) {
            seen.add(parsed);
        }
    }
    return Array.from(seen);
}

export function extractAssigneeIds(assignees?: readonly any[] | null, fallbackId?: unknown): string[] {
    const ids: string[] = [];
    const seen = new Set<number>();
    if (Array.isArray(assignees)) {
        for (const a of assignees) {
            const parsed = toNullableBigIntId(a?.employee?.id ?? a?.employee_id);
            if (parsed !== null && !seen.has(parsed)) {
                seen.add(parsed);
                ids.push(String(parsed));
            }
        }
    }
    if (ids.length === 0 && fallbackId !== undefined) {
        const fb = toNullableBigIntId(fallbackId);
        if (fb !== null) {
            ids.push(String(fb));
        }
    }
    return ids;
}

export function assertNoDbError(res: { error?: any } | null | undefined, context: string): void {
    if (res?.error) {
        console.error(`[DB Error] ${context}:`, res.error);
        throw res.error;
    }
}
