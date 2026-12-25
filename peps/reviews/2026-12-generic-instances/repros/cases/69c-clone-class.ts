import "typesugar/required";
import type { Clone, Debug, Json } from "@typesugar/std";
class Conn { constructor(readonly url: string, private readonly open = true) {} }
class Conn2 { constructor(readonly url: string, private readonly open = true) {} }
class Conn3 { constructor(readonly url: string, private readonly open = true) {} }
enum Color { Red, Blue }
/** @derive(Clone, Debug, Json) */ export interface OneClass { one: Conn }
/** @derive(Clone, Debug, Json) */ export interface ManyClass { many: Conn2[] }
/** @derive(Clone) */ export interface SetClass { set: Set<Conn3> }
/** @derive(Debug) */ export interface SetClassDebug { set: Set<Conn3> }
/** @derive(Json) */ export interface SetClassJson { set: Set<Conn3> }
/** @derive(Clone) */ export interface SetFunction { fs: Set<() => void> }
/** @derive(Debug) */ export interface SetFunctionDebug { fs: Set<() => void> }
/** @derive(Json) */ export interface SetFunctionJson { fs: Set<() => void> }
/** @derive(Clone) */ export interface OnePromise { p: Promise<number> }
/** @derive(Clone) */ export interface SetPromise { ps: Set<Promise<number>> }
/** @derive(Debug) */ export interface OnePromiseDebug { p: Promise<number> }
/** @derive(Json) */ export interface OnePromiseJson { p: Promise<number> }
/** @derive(Clone, Debug, Json) */ export interface Plain { set: { a: Date }[]; colors: Color[] }
