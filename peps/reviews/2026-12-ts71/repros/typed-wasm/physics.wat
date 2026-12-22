;; A small module with every value type a core WASM signature can carry to JavaScript, one import, and a pair of functions that own a handle.
(module
  (import "env" "log" (func $log (param f64)))
  (memory (export "memory") 1)
  (global $live (mut i32) (i32.const 0)) (global $next (mut i32) (i32.const 8))
  (func (export "add") (param f64 f64) (result f64) (f64.add (local.get 0) (local.get 1)))
  (func (export "add_wide") (param i64 i64) (result i64) (i64.add (local.get 0) (local.get 1)))
  (func (export "body_new") (param $mass f64) (result i32) (local $p i32)
    (local.set $p (global.get $next)) (global.set $next (i32.add (local.get $p) (i32.const 8))) (global.set $live (i32.add (global.get $live) (i32.const 1)))
    (f64.store (local.get $p) (local.get $mass)) (call $log (local.get $mass)) (local.get $p))
  (func (export "body_mass") (param i32) (result f64) (f64.load (local.get 0)))
  (func (export "body_free") (param i32) (global.set $live (i32.sub (global.get $live) (i32.const 1))))
  (func (export "live") (result i32) (global.get $live)))
