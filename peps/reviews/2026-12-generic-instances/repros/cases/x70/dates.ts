import "typesugar/required";
import type { Eq, Show } from "@typesugar/std";
export interface Link { href: string }
export interface Page { url: string }
/** @impl */ export const showLink: Show<Link> = { show: (u) => u.href };
export const showPage: Show<Page> = { show: (u) => u.url };
/** @impl */ export const eqLink: Eq<Link> = { equals: (a, b) => a.href === b.href, notEquals: (a, b) => a.href !== b.href };
export const eqPage: Eq<Page> = { equals: (a, b) => a.url === b.url, notEquals: (a, b) => a.url !== b.url };
