/**
 * Effect Macros
 *
 * Attribute macros for defining Effect services and layers,
 * and optimization macros for zero-cost abstraction.
 *
 * @module
 */

export { serviceAttribute, service, type ServiceMethodInfo } from "./service.js";

export { layerAttribute, layerExpression, layer, type LayerInfo } from "./layer.js";

export {
  getLayerDeclaration,
  getProgramLayers,
  type LayerDeclaration,
} from "./service-layer-index.js";

export { resolveLayerMacro, resolveLayer } from "./resolve-layer.js";

export { layerMakeMacro, layerMake } from "./layer-make.js";

export {
  resolveGraph,
  generateLayerComposition,
  formatDebugTree,
  CircularDependencyError,
  type ResolvedLayer,
  type GraphResolution,
} from "./layer-graph.js";

export { compiledAttribute, compileGenExpression, compileGen, compiled } from "./compiled.js";

export { fusedAttribute, fusePipelineExpression, fusePipeline, fused } from "./fused.js";

export {
  specializeSchemaExpression,
  specializeSchemaUnsafeExpression,
  specializeSchema,
  specializeSchemaUnsafe,
} from "./schema-specialize.js";
