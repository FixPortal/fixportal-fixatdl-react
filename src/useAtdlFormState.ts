import { useMemo, useState, useCallback } from 'react'
import type { AtdlStrategyDto, AtdlControlDto } from './types.js'
import { tryEvaluateStateRule } from './StateRuleEvaluator.js'
import {
  flattenControls,
  controlValuesForRules,
  mapControlValuesToParameters,
  assignControlValue,
  isLockedRadio,
  parameterValueSource,
} from './atdlControls.js'
import {
  isUnfilledAtdlValue,
  isBinaryControl,
  normalizeControlValue,
  controlParameterValue,
  parameterWireValue,
  parameterFromWire,
  multiValueEnumIds,
} from './atdlValue.js'
import { MAX_STATE_RULE_DEPTH, type StateRuleAstNode } from './stateRuleAst.js'
import { settleValueRules } from './stateTransitions.js'
import { compareDecimals, formatDecimal } from './decimalValue.js'
import { createClockValue, editClockValue } from './atdlClock.js'
import {
  compareTemporal,
  parseTemporal,
  compareTenor,
  compareMonthYear,
  normalizeTenor,
  normalizeMonthYear,
  normalizeTzTemporal,
  compareTzTemporal,
} from './temporalValue.js'
import { controlRegistry } from './controls/controlRegistry.js'
import { listOptionsFor } from './controls/listOptions.js'

export interface ControlFormState {
  enabled: boolean
  visible: boolean
  required: boolean
  errors: string[]
}

export interface AtdlFormOptions {
  /** Mount-only control values. Explicit null suppresses defaults; remount when switching orders. */
  initialValues?: Record<string, unknown>
  /** Mount-only FIX seed values. Give FormRenderer an order-specific React key when switching orders. */
  initialFixValues?: Record<number, unknown>
  /** Named FIX fields as strings, finite numbers, booleans, or null (known absent). */
  externalValues?: Record<string, unknown>
  isAmendment?: boolean
  clock?: () => Date
}

export interface AtdlFormStateApi {
  /** Null-prototype map; use Object.hasOwn to check for a control ID. */
  values: Record<string, unknown>
  setValue(controlId: string, value: unknown): void
  /** Null-prototype map; use Object.hasOwn to check for a control ID. */
  controlState: Record<string, ControlFormState>
  strategyErrors: string[]
  hasErrors: boolean
}

/**
 * Identity of a strategy document. Property order does not count, and a null
 * member counts as omitted: Contracts writes nulls that way, and the form
 * already treats the two alike. A real change of content still produces a new key.
 */
export function strategyContentKey(value: unknown): string {
  return JSON.stringify(canonicalizeStrategy(value))
}

function canonicalizeStrategy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeStrategy)
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const keys = Object.keys(source)
      .filter((key) => source[key] !== null && source[key] !== undefined)
      .sort()
    const result = Object.create(null) as Record<string, unknown>
    for (const key of keys) result[key] = canonicalizeStrategy(source[key])
    return result
  }
  return value
}

/** One strategy's settled values and validation, including parameter StrategyEdits. */
export function useAtdlFormState(
  document: AtdlStrategyDto,
  options: AtdlFormOptions = {},
): AtdlFormStateApi {
  const { clock } = options
  const { values: validatedExternalValues, errors: externalErrors } = validateExternalValues(
    options.externalValues,
  )
  // The template wrapper is load-bearing: without it React Compiler infers
  // `validatedExternalValues` (a fresh object each render) as the memo dependency and rejects
  // the manual `[contextKey]` list (react-hooks/preserve-manual-memoization). The content key
  // is the point of this memo.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-template-expression
  const contextKey = `${JSON.stringify(validatedExternalValues)}`
  const externalValues = useMemo(
    () => JSON.parse(contextKey) as Record<string, unknown>,
    [contextKey],
  )
  const documentKey = strategyContentKey(document)
  // Content identity refreshes every derived cache, even when the host reuses its DTO object.
  const strategy = useMemo(() => JSON.parse(documentKey) as AtdlStrategyDto, [documentKey])
  const readonlyIds = useMemo(
    () =>
      new Set(
        flattenControls(strategy)
          .filter(
            (control) =>
              control.parameter?.constValue != null ||
              (options.isAmendment && control.parameter?.mutableOnCxlRpl === false),
          )
          .map((control) => control.id),
      ),
    [strategy, options.isAmendment],
  )
  const initialize = () => {
    const seeded = seedValues(strategy, options)
    const settled = settleValueRules(
      strategy,
      seeded.values,
      undefined,
      readonlyIds,
      seeded.now,
      externalValues,
    )
    return {
      ...settled,
      inputErrors: dropRewrittenErrors(seeded.errors, seeded.values, settled.values),
      documentKey,
      contextKey,
    }
  }
  const [runtime, setRuntime] = useState(initialize)
  if (runtime.documentKey !== documentKey) setRuntime(initialize())
  else if (runtime.contextKey !== contextKey) {
    const now = clock?.()
    setRuntime((previous) => {
      const settled = settleValueRules(
        strategy,
        previous.values,
        previous,
        readonlyIds,
        now,
        externalValues,
      )
      return {
        ...previous,
        ...settled,
        inputErrors: dropRewrittenErrors(previous.inputErrors, previous.values, settled.values),
        contextKey,
      }
    })
  }
  const values = runtime.values
  const setValue = useCallback(
    (controlId: string, value: unknown) => {
      if (readonlyIds.has(controlId)) return
      const controls = flattenControls(strategy)
      const control = controls.find((item) => item.id === controlId)
      if (!control) return
      const now = clock?.()
      setRuntime((previous) => {
        const inputErrors: Record<string, string> = Object.assign(
          Object.create(null) as Record<string, string>,
          previous.inputErrors,
        )
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- inputErrors is a null-prototype map keyed by control id; delete is the intended removal.
        delete inputErrors[controlId]
        let normalized: unknown
        try {
          normalized =
            control.type === 'Clock_t'
              ? editClockValue(
                  control,
                  previous.values[controlId],
                  value == null ? '' : String(value),
                  now,
                )
              : normalizeControlValue(control, value)
        } catch (error) {
          inputErrors[controlId] = error instanceof Error ? error.message : String(error)
          return { ...previous, inputErrors }
        }
        const next: Record<string, unknown> = Object.assign(
          Object.create(null) as Record<string, unknown>,
          previous.values,
        )
        try {
          assignControlValue(strategy, next, control, normalized, readonlyIds, now, inputErrors)
        } catch (error) {
          inputErrors[controlId] = error instanceof Error ? error.message : String(error)
          return { ...previous, inputErrors }
        }
        const settled = settleValueRules(strategy, next, previous, readonlyIds, now, externalValues)
        return {
          ...previous,
          ...settled,
          inputErrors: dropRewrittenErrors(inputErrors, previous.values, settled.values),
        }
      })
    },
    [strategy, readonlyIds, clock, externalValues],
  )
  const controlState = useMemo(() => {
    const state = deriveControlState(strategy, values, readonlyIds, externalValues)
    for (const [id, error] of Object.entries(runtime.inputErrors)) state[id]?.errors.push(error)
    return state
  }, [strategy, values, readonlyIds, runtime.inputErrors, externalValues])
  const strategyErrors = [
    ...externalErrors,
    ...runtime.errors,
    ...validateStrategy(strategy, values, externalValues),
  ]
  return {
    values,
    setValue,
    controlState,
    strategyErrors,
    hasErrors:
      strategyErrors.length > 0 ||
      Object.values(controlState).some((state) => state.errors.length > 0),
  }
}

/** Sibling sync and value rules rewrite other controls; a rewritten control's input error is stale. */
function dropRewrittenErrors(
  errors: Record<string, string>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, string> {
  const kept = Object.create(null) as Record<string, string>
  for (const [id, error] of Object.entries(errors)) {
    const a = before[id]
    const b = after[id]
    const same =
      Object.is(a, b) ||
      (Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b))
    if (same) kept[id] = error
  }
  return kept
}

function validateExternalValues(input: Record<string, unknown> = {}) {
  const errors: string[] = []
  const entries = Object.entries(input).filter(([field, value]) => {
    const supported =
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    if (!supported)
      errors.push(
        `${field}: external FIX values must be strings, finite numbers, booleans, or null.`,
      )
    return supported
  })
  return { values: Object.fromEntries(entries), errors }
}

function seedValues(strategy: AtdlStrategyDto, options: AtdlFormOptions) {
  const seeded = Object.create(null) as Record<string, unknown>
  const errors = Object.create(null) as Record<string, string>
  const now = options.clock?.()
  const controls = flattenControls(strategy)
  for (const control of controls) {
    const parameter = control.parameter
    const fixTag = options.isAmendment
      ? parameter?.fixTag
      : control.initPolicy === 'UseFixField'
        ? control.initFixField
        : null
    let value: unknown
    let fromWire = false
    if (parameter?.constValue != null) {
      fromWire = true
      try {
        value =
          parameter.type === 'Boolean_t'
            ? parameter.constValue
            : parameterFromWire(parameter, parameterWireValue(parameter, parameter.constValue))
      } catch (error) {
        value = parameter.constValue
        errors[control.id] = error instanceof Error ? error.message : String(error)
      }
    } else if (options.initialValues && Object.hasOwn(options.initialValues, control.id))
      value = options.initialValues[control.id]
    else if (
      fixTag != null &&
      options.initialFixValues &&
      Object.hasOwn(options.initialFixValues, fixTag)
    ) {
      fromWire = true
      try {
        value = parameter
          ? parameterFromWire(parameter, options.initialFixValues[fixTag])
          : options.initialFixValues[fixTag]
      } catch (error) {
        if (options.isAmendment) {
          value = options.initialFixValues[fixTag]
          errors[control.id] = error instanceof Error ? error.message : String(error)
        } else {
          value =
            control.initValue ??
            parameter?.defaultValue ??
            (isBinaryControl(control) ? false : undefined)
          fromWire = false
        }
      }
      if (fromWire && isBinaryControl(control) && parameter?.enumValues?.length) {
        const siblingSelected =
          control.type === 'RadioButton_t' &&
          control.radioGroup &&
          controls.some(
            (sibling) =>
              sibling.type === 'RadioButton_t' &&
              sibling.radioGroup === control.radioGroup &&
              (sibling.parameterRef ?? sibling.parameter?.name) ===
                (control.parameterRef ?? parameter.name) &&
              sibling.checkedEnumRef === value,
          )
        if (
          value != null &&
          value !== control.checkedEnumRef &&
          value !== control.uncheckedEnumRef &&
          !siblingSelected
        ) {
          if (!options.isAmendment) {
            value = control.initValue ?? false
            fromWire = false
          } else errors[control.id] = 'Unknown binary enumeration value.'
        } else value = value == null ? null : value === control.checkedEnumRef
      }
    } else if (options.isAmendment && parameter?.fixTag != null && options.initialFixValues)
      value = null
    else
      value =
        control.initValue ??
        parameter?.defaultValue ??
        (isBinaryControl(control) ? false : undefined)
    if (value !== undefined) {
      try {
        seeded[control.id] = normalizeSeed(control, value, fromWire, now)
      } catch (error) {
        if (fromWire && !options.isAmendment && control.initPolicy === 'UseFixField') {
          try {
            seeded[control.id] = normalizeSeed(
              control,
              control.initValue ??
                parameter?.defaultValue ??
                (isBinaryControl(control) ? false : null),
              false,
              now,
            )
          } catch (fallbackError) {
            errors[control.id] =
              fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
          }
        } else {
          seeded[control.id] = value
          // Keep a more specific seeding error already recorded for this control.
          errors[control.id] ??= error instanceof Error ? error.message : String(error)
        }
      }
    }
  }
  return { values: seeded, errors, now }
}

function normalizeSeed(
  control: AtdlControlDto,
  value: unknown,
  fromWire: boolean,
  now?: Date,
): unknown {
  if (control.type === 'Clock_t')
    return createClockValue(control, value, now, fromWire ? 'wire' : 'init')
  const normalized = normalizeControlValue(control, value)
  if (fromWire && !isUnfilledAtdlValue(normalized)) {
    // A slider is discrete when SliderControl renders it so: listItems or parameter enums.
    const options =
      control.type === 'Slider_t' ? listOptionsFor(control) : (control.listItems ?? [])
    const numeric =
      control.type === 'SingleSpinner_t' ||
      control.type === 'DoubleSpinner_t' ||
      (control.type === 'Slider_t' && !options.length)
    if (numeric && compareDecimals(normalized, normalized) === null)
      throw new Error('Invalid numeric FIX initialization value.')
    if (isBinaryControl(control) && typeof normalized !== 'boolean')
      throw new Error('Invalid Boolean FIX initialization value.')
    const list = ['DropDownList_t', 'SingleSelectList_t', 'RadioButtonList_t', 'Slider_t'].includes(
      control.type,
    )
    if (list && options.length && !options.some((item) => item.enumId === normalized))
      throw new Error('Unknown list FIX initialization value.')
  }
  return structuredClone(normalized)
}

function deriveControlState(
  strategy: AtdlStrategyDto,
  values: Record<string, unknown>,
  readonlyIds: Set<string>,
  externalValues: Record<string, unknown> = {},
): Record<string, ControlFormState> {
  const result = Object.create(null) as Record<string, ControlFormState>
  const ruleValues = { ...externalValues, ...controlValuesForRules(strategy, values) }
  // Hoisted: flattenControls is a full recursive panel walk and this derive runs on every value
  // change, so calling it inside the loop below made the derive O(n^2) in control count. seedValues
  // and setValue already hoist it the same way.
  const controls = flattenControls(strategy)
  for (const control of controls) {
    const state = {
      enabled: true,
      visible: true,
      required: control.parameter?.useValue === 'required',
      errors: [] as string[],
    }
    // An active rule decides its effect; a false condition applies the inverse attribute,
    // including at initialization, only while no rule with the same effect is active.
    const decided = { enabled: false, visible: false }
    for (const rule of control.stateRules ?? []) {
      const active = tryEvaluateStateRule(rule.expression as StateRuleAstNode, ruleValues)
      if (active === null) {
        state.errors.push('Invalid or unsupported state rule.')
        continue
      }
      if (rule.effect !== 'enabled' && rule.effect !== 'visible') continue
      if (active) {
        state[rule.effect] = rule.targetValue
        decided[rule.effect] = true
      } else if (!decided[rule.effect]) state[rule.effect] = !rule.targetValue
    }
    if (readonlyIds.has(control.id) || isLockedRadio(control, controls, values, readonlyIds))
      state.enabled = false
    const source = parameterValueSource(strategy, values, control, controls)
    const selectedRadio = control.type === 'RadioButton_t' && source.id !== control.id
    if (!selectedRadio)
      state.errors.push(...validateControl(source, values[source.id], state.required))
    if (!Object.hasOwn(controlRegistry, control.type))
      state.errors.push(`Unsupported control type: ${control.type}`)
    // Percent-to-fraction conversion reads control.parameter; without it the value is sent 100x off.
    const ref = control.parameterRef
    if (
      ref &&
      !control.parameter &&
      strategy.parameters.some(
        (item) => item.name === ref && item.type === 'Percentage_t' && !item.enumValues?.length,
      )
    )
      state.errors.push(
        `Control must carry its Percentage_t parameter ${ref} inline to convert the value.`,
      )
    result[control.id] = state
  }
  return result
}

function validateStrategy(
  strategy: AtdlStrategyDto,
  values: Record<string, unknown>,
  externalValues: Record<string, unknown> = {},
): string[] {
  const parameters = mapControlValuesToParameters(strategy, values)
  const wireValues: Record<string, unknown> = Object.assign(
    Object.create(null) as Record<string, unknown>,
    externalValues,
  )
  const errors: string[] = []
  for (const parameter of strategy.parameters) {
    const logical =
      parameter.constValue ??
      (Object.hasOwn(parameters, parameter.name) ? parameters[parameter.name] : undefined)
    const wire = parameterWireValue(parameter, logical)
    wireValues[parameter.name] = wire
    if (parameter.type === 'Boolean_t') {
      if (typeof logical === 'boolean') wireValues[parameter.name] = logical
      else if (wire === (parameter.trueWireValue ?? 'Y')) wireValues[parameter.name] = true
      else if (wire === (parameter.falseWireValue ?? 'N')) wireValues[parameter.name] = false
    }
  }
  for (const edit of strategy.strategyEdits ?? []) {
    const satisfied = tryEvaluateStateRule(edit.expression as StateRuleAstNode, wireValues)
    if (satisfied === null) errors.push('Invalid or unsupported strategy rule.')
    else if (!satisfied) errors.push(edit.errorMessage || 'Invalid or unsupported strategy rule.')
  }
  const missing = new Set<string>()
  const collectMissing = (node: StateRuleAstNode, depth = 0) => {
    if (!node || depth > MAX_STATE_RULE_DEPTH) return
    if (node.kind === 'compare') {
      for (const field of [node.field, node.field2]) {
        if (field?.startsWith('FIX_') && !Object.hasOwn(externalValues, field)) missing.add(field)
      }
    } else if (Array.isArray(node.children))
      node.children.forEach((child) => {
        collectMissing(child, depth + 1)
      })
  }
  for (const edit of strategy.strategyEdits ?? [])
    collectMissing(edit.expression as StateRuleAstNode)
  for (const control of flattenControls(strategy))
    for (const rule of control.stateRules ?? []) collectMissing(rule.expression as StateRuleAstNode)
  for (const field of missing) errors.push(`The host must supply ${field} for rule evaluation.`)
  return errors
}

const INTEGER_TYPES = new Set([
  'Int_t',
  'NumInGroup_t',
  'Length_t',
  'SeqNum_t',
  'TagNum_t',
  'NumInMsg_t',
])
const FLOAT_TYPES = new Set([
  'Float_t',
  'Qty_t',
  'Price_t',
  'PriceOffset_t',
  'Amt_t',
  'Percentage_t',
])
const INTEGER_PATTERN = /^[+-]?\d+$/
const DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/

function validateControl(control: AtdlControlDto, raw: unknown, required: boolean): string[] {
  const errors: string[] = []
  const parameter = control.parameter
  const logical = controlParameterValue(control, raw)
  const value = parameter ? parameterWireValue(parameter, logical, false) : logical
  const requiredValue = parameter?.type === 'Boolean_t' ? logical : value
  if (required && isUnfilledAtdlValue(requiredValue)) errors.push('This field is required.')
  if (isUnfilledAtdlValue(value)) return errors
  if (isBinaryControl(control) && typeof raw !== 'boolean')
    errors.push('Must be checked or unchecked.')
  if (parameter?.enumValues?.length && control.type !== 'EditableDropDownList_t') {
    const selections =
      multiValueEnumIds(parameter, logical) ?? (Array.isArray(logical) ? logical : [logical])
    if (selections.some((id) => !parameter.enumValues?.some((item) => item.enumId === id)))
      errors.push('Must be a declared enumeration value.')
  }
  if (
    (control.type === 'MultiSelectList_t' || control.type === 'CheckBoxList_t') &&
    !errors.includes('Must be a declared enumeration value.')
  ) {
    const listed = listOptionsFor(control)
    if (
      listed.length &&
      Array.isArray(raw) &&
      raw.some((id) => !listed.some((item) => item.enumId === id))
    )
      errors.push('Must be a listed selection.')
  }
  const type = parameter?.type ?? ''
  const text = String(value)
  if (text.includes('\u0001')) errors.push('A value cannot contain the FIX field delimiter.')
  if (type === 'Char_t' && text.length !== 1) errors.push('Must be exactly one character.')
  if (parameter?.minLength != null && text.length < parameter.minLength)
    errors.push(`Must contain at least ${parameter.minLength} characters.`)
  if (parameter?.maxLength != null && text.length > parameter.maxLength)
    errors.push(`Must contain at most ${parameter.maxLength} characters.`)
  if (
    type === 'Boolean_t' &&
    value !== (parameter?.trueWireValue ?? 'Y') &&
    value !== (parameter?.falseWireValue ?? 'N')
  )
    errors.push('Must be a declared Boolean value.')
  if (type === 'Tenor_t' || type === 'MonthYear_t') {
    const normalized = type === 'Tenor_t' ? normalizeTenor(value) : normalizeMonthYear(value)
    const compare = type === 'Tenor_t' ? compareTenor : compareMonthYear
    if (normalized === null) errors.push(`Must be a valid ${type} value.`)
    if (parameter?.min != null && (compare(value, parameter.min) ?? 0) < 0)
      errors.push(`Must be ≥ ${parameter.min}.`)
    if (parameter?.max != null && (compare(value, parameter.max) ?? 0) > 0)
      errors.push(`Must be ≤ ${parameter.max}.`)
  }
  if (type === 'TZTimeOnly_t' || type === 'TZTimestamp_t') {
    if (normalizeTzTemporal(value, type) === null) errors.push(`Must be a valid FIX ${type} value.`)
    if (parameter?.min != null && compareTzTemporal(value, parameter.min) === -1)
      errors.push(`Must be ≥ ${parameter.min}.`)
    if (parameter?.max != null && compareTzTemporal(value, parameter.max) === 1)
      errors.push(`Must be ≤ ${parameter.max}.`)
  }
  if (INTEGER_TYPES.has(type) && !INTEGER_PATTERN.test(text)) errors.push('Must be a whole number.')
  if (
    FLOAT_TYPES.has(type) &&
    !(typeof raw === 'number' && Number.isFinite(raw)) &&
    !DECIMAL_PATTERN.test(text)
  )
    errors.push('Must be a number.')
  if (typeof raw === 'number' && !Number.isFinite(raw)) errors.push('Must be a finite number.')
  if (INTEGER_TYPES.has(type) || FLOAT_TYPES.has(type)) {
    const boundedValue = type === 'Percentage_t' ? logical : value
    const defaultMin = ['Qty_t', 'Price_t', 'PriceOffset_t', 'Amt_t', 'Percentage_t'].includes(type)
      ? 0
      : null
    const min = parameter?.min ?? defaultMin
    const displayBound = (bound: unknown) =>
      type === 'Percentage_t' ? (formatDecimal(bound, null, -2) ?? String(bound)) : String(bound)
    if (min != null && compareDecimals(boundedValue, min) === -1)
      errors.push(`Must be ≥ ${displayBound(min)}.`)
    if (parameter?.max != null && compareDecimals(boundedValue, parameter.max) === 1)
      errors.push(`Must be ≤ ${displayBound(parameter.max)}.`)
    const typeMin = INTEGER_TYPES.has(type)
      ? type === 'Int_t'
        ? '-2147483648'
        : '1'
      : '-79228162514264337593543950335'
    const typeMax = INTEGER_TYPES.has(type)
      ? type === 'Int_t'
        ? '2147483647'
        : '4294967295'
      : '79228162514264337593543950335'
    if (
      compareDecimals(boundedValue, typeMin) === -1 ||
      compareDecimals(boundedValue, typeMax) === 1
    )
      errors.push(`Value is outside the ${type} range.`)
  }
  if (['UTCTimestamp_t', 'UTCTimeOnly_t', 'UTCDateOnly_t', 'LocalMktDate_t'].includes(type)) {
    const temporal = parseTemporal(value)
    const expectsDate = type !== 'UTCTimeOnly_t'
    if (!temporal || (expectsDate && !temporal.date) || (!expectsDate && temporal.date))
      errors.push(`Must be a valid FIX ${type} value.`)
    let boundedValue = value
    if (type === 'UTCTimestamp_t' && parameter?.localMktTz && temporal) {
      try {
        boundedValue = createClockValue(
          { ...control, localMktTz: parameter.localMktTz },
          value,
          undefined,
          'wire',
        )?.localDateTime
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error))
      }
    }
    if (
      parameter?.min != null &&
      compareTemporal(parseTemporal(parameter.min)?.date ? value : boundedValue, parameter.min) ===
        -1
    )
      errors.push(`Must be ≥ ${parameter.min}.`)
    if (
      parameter?.max != null &&
      compareTemporal(parseTemporal(parameter.max)?.date ? value : boundedValue, parameter.max) ===
        1
    )
      errors.push(`Must be ≤ ${parameter.max}.`)
  }
  return errors
}
