declare const _default: import("@typesugar/fp").Option<{
    new (): {
        width: number;
    };
    count: number;
}>;
export default _default;
export declare const Split: import("@typesugar/fp").Option<{
    new (seconds: number): {
        readonly seconds: number;
        label(): string;
    };
}>;
