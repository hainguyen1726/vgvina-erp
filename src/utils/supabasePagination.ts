export async function fetchAllRows<T>(
    queryFactory: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
    pageSize: number = 1000
): Promise<T[]> {
    const all: T[] = [];
    let from = 0;

    while (true) {
        const to = from + pageSize - 1;
        const { data, error } = await queryFactory(from, to);
        if (error) throw error;

        const batch = data || [];
        all.push(...batch);

        if (batch.length < pageSize) break;
        from += pageSize;
    }

    return all;
}
