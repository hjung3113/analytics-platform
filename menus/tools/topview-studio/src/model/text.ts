/** Small text helpers of the Layouts screen. */
import type { LayoutIssue, LayoutIssueCode } from '@eqv/core';
import type { FieldError } from '@ap/contracts';

const CODE_TEXT: Record<string, string> = {
  duplicate: '이미 사용 중인 EV Template id입니다.',
  bundled_template_id: '기본 제공 EV Template id는 사용할 수 없습니다.',
  invalid: '형식이 올바르지 않습니다.',
  not_found: '찾을 수 없습니다.',
  id_mismatch: 'Layout id가 문서의 id와 다릅니다.',
  kind_not_equipment_layout: '저장 대상: equipment-layout',
  hash_mismatch: '저장된 Revision이 해시와 맞지 않습니다.',
};

export const fieldErrorCode = (code: string): string => CODE_TEXT[code] ?? code;

/** `path: message` of one server field error, for the first-error line of a refused write. */
export const fieldErrorLine = (error: FieldError): string => `${error.path.join('.') || '(root)'}: ${fieldErrorCode(error.code)}`;

export const errorFor = (errors: readonly FieldError[], field: string): FieldError | undefined => errors.find((e) => e.path[0] === field);

const LAYOUT_ISSUE_TEXT: Record<LayoutIssueCode, string> = {
  schema: '설비 Layout JSON 형식이 아닙니다.',
  'duplicate-id': '같은 ID가 중복되어 있습니다.',
  'unknown-reference': '존재하지 않는 Component·포트·근거를 가리키는 참조가 있습니다.',
  'unknown-level': '정의되지 않은 Level을 가리키는 Component가 있습니다.',
  'hierarchy-cycle': 'Component 부모 관계에 순환이 있습니다.',
  'handler-not-robot': '이송 담당 Component의 역할이 robot이 아닙니다.',
  'self-loop': '연결의 양 끝이 같은 위치로 되어 있습니다.',
  'verified-without-evidence': '검증됨(verified) 출처에 근거가 빠져 있습니다.',
  'role-cardinality': '역할별 Component 수가 허용 범위를 벗어났습니다.',
  'site-position-outside-footprint': 'Holding Site 위치가 Component 영역을 벗어납니다.',
};
const LAYOUT_FILE_HINT = '설비 Layout JSON(*.layout.json) 파일을 고르세요.';
const IMPORT_ERROR_META = {
  unreadable: { code: 'unreadable', text: '파일을 읽을 수 없습니다.', hint: LAYOUT_FILE_HINT },
  not_json: { code: 'not_json', text: 'JSON 형식으로 읽을 수 없는 파일입니다.', hint: LAYOUT_FILE_HINT },
  not_equipment_layout: { code: 'kind_not_equipment_layout', text: '설비 Layout(equipment-layout) 파일만 가져올 수 있습니다.', hint: `kind가 equipment-layout인 ${LAYOUT_FILE_HINT}` },
} as const;

export const layoutIssueText = (code: LayoutIssueCode): string => LAYOUT_ISSUE_TEXT[code];
export type LayoutImportError = { lines: readonly { code: string; text: string }[]; hint: string; details: readonly string[] };

/** Turns `validateLayout` issues into Korean lines, a file-choice hint, and raw diagnostics for the collapsed «자세히». */
export function layoutValidationError(issues: readonly LayoutIssue[]): LayoutImportError {
  const codes = [...new Set(issues.map((issue) => issue.code))];
  return {
    lines: codes.map((code) => ({ code, text: LAYOUT_ISSUE_TEXT[code] })),
    hint: codes.includes('schema') ? LAYOUT_FILE_HINT : `문제를 고친 ${LAYOUT_FILE_HINT}`,
    details: issues.map((issue) => `${issue.code} · ${issue.path.join('.') || '(root)'}: ${issue.message}`),
  };
}

export function layoutImportError(kind: keyof typeof IMPORT_ERROR_META, detail?: string): LayoutImportError {
  const { code, text, hint } = IMPORT_ERROR_META[kind];
  return { lines: [{ code, text }], hint, details: detail ? [detail] : [] };
}


