declare const implicitly: unique symbol;
export type Implicit<T> = T & { readonly [implicitly]?: never };
export type Plain<T> = T;
export declare function implicit<T>(): T;
