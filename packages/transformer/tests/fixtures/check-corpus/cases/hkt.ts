// The HKT rewrite turns `F<A>` into `Kind<F, A>` and adds an import of
// `Kind`, so A's text is not the text as written: an error after a rewritten
// reference on the same line, and on the lines below the added import, must
// land where it was written.

export interface Box<F> { get(fa: F<number>): string; bad: /*!TS2304*/Missing }

export const /*!TS2322*/n: string = 1;
