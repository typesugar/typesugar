<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, shallowRef, computed } from "vue";
import type * as Monaco from "monaco-editor";
import { compressToEncodedURIComponent } from "lz-string";
import { CompileClient, describeProblems } from "./playground-compile-client";
import { disableBuiltInDiagnostics } from "./playground-monaco";

interface TransformResult {
  original: string;
  code: string;
  changed: boolean;
  diagnostics: Array<{
    file: string;
    start: number;
    length: number;
    message: string;
    severity: "error" | "warning";
    line?: number;
    column?: number;
  }>;
  preprocessed?: boolean;
}

type ServerCompileResult = Pick<TransformResult, "code" | "changed" | "diagnostics">;

const compileClient = new CompileClient<ServerCompileResult>("PlaygroundEmbed");

const props = withDefaults(
  defineProps<{
    code: string;
    readonly?: boolean;
    height?: string;
    hideOutput?: boolean;
    title?: string;
  }>(),
  {
    readonly: false,
    height: "300px",
    hideOutput: false,
    title: "",
  }
);

const inputContainer = ref<HTMLElement | null>(null);
const outputContainer = ref<HTMLElement | null>(null);
const inputEditor = shallowRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
const outputEditor = shallowRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
const monaco = shallowRef<typeof Monaco | null>(null);

const isLoading = ref(true);
const transformError = ref<string | null>(null);
const lastResult = ref<TransformResult | null>(null);
const showOutput = ref(!props.hideOutput);

const fileName = computed(() => "input.ts");

const problems = computed(() => describeProblems(lastResult.value?.diagnostics ?? []));

function registerTypesugarThemes(monacoInstance: typeof Monaco) {
  if ((registerTypesugarThemes as { done?: boolean }).done) return;
  (registerTypesugarThemes as { done?: boolean }).done = true;

  monacoInstance.editor.defineTheme("typesugar-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "annotation.typeclass", foreground: "c678dd", fontStyle: "bold" },
      { token: "annotation.impl", foreground: "c678dd", fontStyle: "bold" },
      { token: "annotation.deriving", foreground: "c678dd", fontStyle: "bold" },
      { token: "annotation.derive", foreground: "c678dd", fontStyle: "bold" },
      { token: "annotation.extension", foreground: "c678dd", fontStyle: "bold" },
      { token: "annotation.comptime", foreground: "e5c07b", fontStyle: "bold" },
      { token: "annotation.macro", foreground: "c678dd", fontStyle: "bold" },
      { token: "annotation", foreground: "c678dd" },
      { token: "operator.pipeline", foreground: "56b6c2", fontStyle: "bold" },
      { token: "operator.cons", foreground: "56b6c2", fontStyle: "bold" },
      { token: "operator.kind", foreground: "56b6c2" },
      { token: "type.identifier.hkt", foreground: "e5c07b", fontStyle: "italic" },
      { token: "type.identifier.placeholder", foreground: "e5c07b", fontStyle: "italic" },
      { token: "type.identifier", foreground: "e5c07b" },
    ],
    colors: {},
  });

  monacoInstance.editor.defineTheme("typesugar-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "annotation.typeclass", foreground: "a626a4", fontStyle: "bold" },
      { token: "annotation.impl", foreground: "a626a4", fontStyle: "bold" },
      { token: "annotation.deriving", foreground: "a626a4", fontStyle: "bold" },
      { token: "annotation.derive", foreground: "a626a4", fontStyle: "bold" },
      { token: "annotation.extension", foreground: "a626a4", fontStyle: "bold" },
      { token: "annotation.comptime", foreground: "986801", fontStyle: "bold" },
      { token: "annotation.macro", foreground: "a626a4", fontStyle: "bold" },
      { token: "annotation", foreground: "a626a4" },
      { token: "operator.pipeline", foreground: "0184bc", fontStyle: "bold" },
      { token: "operator.cons", foreground: "0184bc", fontStyle: "bold" },
      { token: "operator.kind", foreground: "0184bc" },
      { token: "type.identifier.hkt", foreground: "986801", fontStyle: "italic" },
      { token: "type.identifier.placeholder", foreground: "986801", fontStyle: "italic" },
      { token: "type.identifier", foreground: "986801" },
    ],
    colors: {},
  });
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

async function doTransform() {
  if (!inputEditor.value) return;
  // This run covers the scheduled one, which would only cancel it and start over.
  if (debounceTimer) clearTimeout(debounceTimer);

  const code = inputEditor.value.getValue();
  transformError.value = null;

  try {
    const outcome = await compileClient.compile({ code, fileName: fileName.value, strict: false });
    if (outcome.status === "superseded") return;
    if (outcome.status === "failed") {
      transformError.value = "Server compile failed or timed out.";
      return;
    }
    const { result } = outcome;

    const diagnostics = result.diagnostics.map((d) => {
      const model = inputEditor.value?.getModel();
      if (model && typeof d.start === "number") {
        const pos = model.getPositionAt(d.start);
        return { ...d, line: pos.lineNumber, column: pos.column };
      }
      return d;
    });

    lastResult.value = {
      original: code,
      code: result.code,
      changed: result.changed,
      diagnostics,
    };
    outputEditor.value?.setValue(result.code);

    if (problems.value.level === "error") {
      transformError.value = diagnostics.map((d) => d.message).join("; ");
    }
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    transformError.value = err.message;
  }
}

function scheduleTransform() {
  if (props.readonly) return;
  // Its positions are for the text before this edit.
  compileClient.cancel();
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(doTransform, 300);
}

function openInPlayground() {
  const code = inputEditor.value?.getValue() ?? props.code;
  const compressed = compressToEncodedURIComponent(code);
  const params = new URLSearchParams({ code: compressed });
  const url = `/playground#${params.toString()}`;
  window.open(url, "_blank");
}

function toggleOutput() {
  showOutput.value = !showOutput.value;
}

async function initMonaco() {
  if (typeof window === "undefined") return;

  try {
    const loader = await import("@monaco-editor/loader");
    const monacoInstance = await loader.default.init();
    monaco.value = monacoInstance;

    registerTypesugarThemes(monacoInstance);
    disableBuiltInDiagnostics(monacoInstance);

    const isDark = document.documentElement.classList.contains("dark");
    const theme = isDark ? "typesugar-dark" : "typesugar-light";

    if (inputContainer.value) {
      inputEditor.value = monacoInstance.editor.create(inputContainer.value, {
        value: props.code,
        language: "typescript",
        theme,
        minimap: { enabled: false },
        fontSize: 13,
        lineNumbers: "on",
        scrollBeyondLastLine: false,
        automaticLayout: true,
        tabSize: 2,
        wordWrap: "on",
        padding: { top: 8, bottom: 8 },
        readOnly: props.readonly,
        scrollbar: {
          vertical: "auto",
          horizontal: "auto",
          verticalScrollbarSize: 8,
          horizontalScrollbarSize: 8,
        },
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        overviewRulerBorder: false,
        folding: false,
        renderLineHighlight: props.readonly ? "none" : "line",
        contextmenu: !props.readonly,
      });

      if (!props.readonly) {
        inputEditor.value.onDidChangeModelContent(() => {
          scheduleTransform();
        });
      }
    }

    if (outputContainer.value && !props.hideOutput) {
      outputEditor.value = monacoInstance.editor.create(outputContainer.value, {
        value: "",
        language: "javascript",
        theme,
        minimap: { enabled: false },
        fontSize: 13,
        lineNumbers: "on",
        scrollBeyondLastLine: false,
        automaticLayout: true,
        tabSize: 2,
        wordWrap: "on",
        readOnly: true,
        padding: { top: 8, bottom: 8 },
        scrollbar: {
          vertical: "auto",
          horizontal: "auto",
          verticalScrollbarSize: 8,
          horizontalScrollbarSize: 8,
        },
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        overviewRulerBorder: false,
        folding: false,
        renderLineHighlight: "none",
        contextmenu: false,
      });
    }

    isLoading.value = false;
    doTransform();

    const observer = new MutationObserver(() => {
      const isDark = document.documentElement.classList.contains("dark");
      const newTheme = isDark ? "typesugar-dark" : "typesugar-light";
      monacoInstance.editor.setTheme(newTheme);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  } catch (e) {
    console.error("Failed to initialize Monaco:", e);
    transformError.value = `Failed to load editor: ${e}`;
    isLoading.value = false;
  }
}

watch(
  () => props.code,
  (newCode) => {
    if (inputEditor.value && newCode !== inputEditor.value.getValue()) {
      inputEditor.value.setValue(newCode);
    }
  }
);

onMounted(() => {
  initMonaco();
});

onUnmounted(() => {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  compileClient.cancel();
  inputEditor.value?.dispose();
  outputEditor.value?.dispose();
});
</script>

<template>
  <div class="playground-embed" :style="{ '--embed-height': height }">
    <!-- Header -->
    <div class="embed-header">
      <div class="embed-header-left">
        <span v-if="title" class="embed-title">{{ title }}</span>
        <span class="embed-file-type">.ts</span>
        <span v-if="readonly" class="embed-readonly-badge">Read-only</span>
        <span v-if="problems.text" class="embed-problem-badge" :class="problems.level">{{
          problems.text
        }}</span>
      </div>
      <div class="embed-header-right">
        <button
          v-if="!hideOutput"
          class="embed-toggle-btn"
          @click="toggleOutput"
          :title="showOutput ? 'Hide output' : 'Show output'"
        >
          {{ showOutput ? "◀ Hide Output" : "▶ Show Output" }}
        </button>
        <button class="embed-open-btn" @click="openInPlayground" title="Open in full playground">
          ↗ Open in Playground
        </button>
      </div>
    </div>

    <!-- Editor panels -->
    <div class="embed-content" :class="{ 'hide-output': !showOutput || hideOutput }">
      <div class="embed-panel input-panel">
        <div class="panel-label">
          <span>Input</span>
          <span class="file-name">{{ fileName }}</span>
        </div>
        <div ref="inputContainer" class="embed-editor" />
      </div>

      <div v-if="!hideOutput && showOutput" class="embed-panel output-panel">
        <div class="panel-label">
          <span>Output</span>
          <span class="file-name">.js</span>
        </div>
        <div ref="outputContainer" class="embed-editor" />
      </div>
    </div>

    <!-- Loading overlay -->
    <div v-if="isLoading" class="embed-loading">
      <div class="embed-spinner"></div>
      <span>Loading...</span>
    </div>
  </div>
</template>

<style scoped>
.playground-embed {
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  overflow: hidden;
  background: var(--vp-c-bg);
  margin: 16px 0;
  position: relative;
}

.embed-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--vp-c-bg-soft);
  border-bottom: 1px solid var(--vp-c-divider);
  gap: 8px;
  flex-wrap: wrap;
}

.embed-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.embed-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.embed-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.embed-file-type {
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  padding: 2px 6px;
  border-radius: 4px;
}

.embed-readonly-badge {
  font-size: 10px;
  color: var(--vp-c-text-3);
  background: var(--vp-c-bg-mute);
  padding: 2px 6px;
  border-radius: 4px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.embed-problem-badge {
  font-size: 10px;
  color: white;
  background: var(--vp-c-red-1);
  padding: 2px 6px;
  border-radius: 4px;
}

.embed-problem-badge.warning {
  color: var(--vp-c-yellow-1);
  background: var(--vp-c-yellow-soft);
}

.embed-toggle-btn,
.embed-open-btn {
  font-size: 12px;
  padding: 4px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  cursor: pointer;
  transition: all 0.2s;
  white-space: nowrap;
}

.embed-toggle-btn:hover,
.embed-open-btn:hover {
  background: var(--vp-c-bg-mute);
  color: var(--vp-c-text-1);
}

.embed-open-btn {
  background: var(--vp-c-brand-soft);
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.embed-open-btn:hover {
  background: var(--vp-c-brand-1);
  color: white;
}

.embed-content {
  display: grid;
  grid-template-columns: 1fr 1fr;
  height: var(--embed-height);
  min-height: 150px;
}

.embed-content.hide-output {
  grid-template-columns: 1fr;
}

.embed-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.input-panel {
  border-right: 1px solid var(--vp-c-divider);
}

.embed-content.hide-output .input-panel {
  border-right: none;
}

.panel-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 12px;
  background: var(--vp-c-bg-soft);
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--vp-c-text-3);
}

.file-name {
  font-family: var(--vp-font-family-mono);
  text-transform: none;
  letter-spacing: normal;
}

.embed-editor {
  flex: 1;
  min-height: 0;
}

.embed-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: var(--vp-c-bg);
  font-size: 13px;
  color: var(--vp-c-text-2);
}

.embed-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid var(--vp-c-divider);
  border-top-color: var(--vp-c-brand-1);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 640px) {
  .embed-content {
    grid-template-columns: 1fr;
  }

  .input-panel {
    border-right: none;
    border-bottom: 1px solid var(--vp-c-divider);
  }

  .embed-content:not(.hide-output) {
    height: calc(var(--embed-height) * 2);
  }

  .embed-header {
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
  }

  .embed-header-right {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
