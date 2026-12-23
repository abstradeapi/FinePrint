// Fineprint oracle: wraps the official parano1d noid_tx crate as a reference
// interpreter. Reads one JSON request from stdin, writes one JSON response to
// stdout. Used only for differential testing and counterexample replay.

use std::io::Read;

use noid_poseidon2b::primitives::Address;
use noid_tx::experimental_object::applications::{
    allowance_wallet, period_budget_wallet, recurring_payment, refundable_payment,
    timelocked_vault, tranche_vesting, PeriodBudget, RecurringPayment, TrancheVesting,
};
use noid_tx::experimental_object::integer_program::{
    self, Context, Instruction, Opcode, Operand, Predicate, PredicateSource, Register,
};
use noid_tx::experimental_object::{ObjectOpening, ObjectRules};
use noid_core::Block128;
use noid_tx::*;
use serde_json::{json, Value};

fn opcode_name(o: Opcode) -> &'static str {
    match o {
        Opcode::Keep => "keep",
        Opcode::Move => "move",
        Opcode::Add => "add",
        Opcode::Subtract => "subtract",
        Opcode::Min => "min",
        Opcode::Max => "max",
        Opcode::LessThan => "less_than",
        Opcode::Equal => "equal",
        Opcode::AssertEqual => "assert_equal",
        Opcode::AssertLessOrEqual => "assert_less_or_equal",
    }
}

fn reg_name(r: Register) -> &'static str {
    match r {
        Register::State0 => "state0",
        Register::State1 => "state1",
        Register::Scratch0 => "scratch0",
        Register::Scratch1 => "scratch1",
    }
}

fn operand_name(o: Operand) -> &'static str {
    match o {
        Operand::State0 => "state0",
        Operand::State1 => "state1",
        Operand::Scratch0 => "scratch0",
        Operand::Scratch1 => "scratch1",
        Operand::Immediate => "immediate",
        Operand::Height => "height",
        Operand::Fee => "fee",
        Operand::Payout => "payout",
        Operand::Retained => "retained",
        Operand::InputAmount => "input_amount",
        Operand::BeforeDeadline => "before_deadline",
        Operand::Terminal => "terminal",
        Operand::HasPayout => "has_payout",
        Operand::Zero => "zero",
        Operand::One => "one",
        Operand::AfterDeadline => "after_deadline",
        Operand::PayoutOwner0 => "payout_owner0",
        Operand::PayoutOwner1 => "payout_owner1",
        Operand::PayoutOwner2 => "payout_owner2",
        Operand::PayoutOwner3 => "payout_owner3",
        Operand::InputCreationId => "input_creation_id",
        Operand::InputSlot => "input_slot",
        Operand::RetainedSlot => "retained_slot",
        Operand::PayoutSlot => "payout_slot",
    }
}

fn pred_src_name(p: PredicateSource) -> &'static str {
    match p {
        PredicateSource::Always => "always",
        PredicateSource::BeforeDeadline => "before_deadline",
        PredicateSource::Terminal => "terminal",
        PredicateSource::HasPayout => "has_payout",
        PredicateSource::Scratch0 => "scratch0",
        PredicateSource::Scratch1 => "scratch1",
    }
}

fn addr_from_hex(h: &str) -> Address {
    let v = hex::decode(h).expect("addr hex");
    let mut a = [0u8; 32];
    assert_eq!(v.len(), 32);
    a.copy_from_slice(&v);
    Address(a)
}

fn addr_to_hex(a: &Address) -> String {
    hex::encode(a.0)
}

fn decode(obj: &ObjectOpening) -> Value {
    let mut program = Vec::new();
    for step in 0..integer_program::PROGRAM_STEPS {
        let ins = Instruction::from_fields(obj.program[step]).unwrap();
        program.push(json!({
            "opcode": opcode_name(ins.opcode),
            "destination": reg_name(ins.destination),
            "left": operand_name(ins.left),
            "right": operand_name(ins.right),
            "predicate": {"source": pred_src_name(ins.predicate.source), "inverted": ins.predicate.inverted},
            "immediate": ins.immediate,
        }));
    }
    let state = integer_program::unpack_state(obj.state);
    json!({
        "abi_version": 3,
        "code_id": hex::encode(obj.code_id()),
        "address": obj.root().to_bech32(),
        "address_hex": addr_to_hex(&obj.root()),
        "state": [state[0], state[1]],
        "state_hex": hex::encode(obj.state.0.to_le_bytes()),
        "program": program,
        "claim_authority": addr_to_hex(&obj.claim_authority),
        "recovery_authority": addr_to_hex(&obj.recovery_authority),
        "claim_authority_addr": obj.claim_authority.to_bech32(),
        "recovery_authority_addr": obj.recovery_authority.to_bech32(),
        "claim_recipient": addr_to_hex(&obj.claim_recipient),
        "recovery_recipient": addr_to_hex(&obj.recovery_recipient),
        "claim_recipient_addr": obj.claim_recipient.to_bech32(),
        "recovery_recipient_addr": obj.recovery_recipient.to_bech32(),
        "deadline_height": obj.deadline,
        "max_fee_micronoid": obj.rules.max_fee,
        "min_retained_micronoid": obj.rules.min_retained,
        "max_payout_micronoid": obj.rules.max_payout,
        "modes": obj.rules.modes,
        "claim_can_continue": obj.rules.modes & 1 != 0,
        "claim_can_close": obj.rules.modes & 2 != 0,
        "recovery_can_continue": obj.rules.modes & 4 != 0,
        "recovery_can_close": obj.rules.modes & 8 != 0,
        "unrestricted_payout_recipient": obj.rules.modes & 16 != 0,
    })
}

struct Call {
    height: u64,
    terminal: bool,
    fee: u64,
    payout: u64,
    has_payout: bool,
    payout_owner: Address,
    input_slot: u32,
    input_creation_id: u64,
    retained_slot: u32,
    payout_slot: u32,
}

fn run_call(obj: &ObjectOpening, input_amount: u64, c: &Call) -> Result<(ObjectOpening, u64), (String, String)> {
    let retained = match input_amount.checked_sub(c.fee).and_then(|a| a.checked_sub(c.payout)) {
        Some(r) => r,
        None => return Err(("Balance".into(), "input < fee + payout".into())),
    };

    let mut inputs = [TxInput::dummy(); TX_INPUTS];
    inputs[0] = TxInput { slot_index: c.input_slot, amount: input_amount, creation_id: c.input_creation_id };
    let mut outputs = [TxOutput::dummy(); TX_OUTPUTS];
    outputs[0] = TxOutput { slot_index: c.retained_slot, amount: retained, owner: Address([0u8; 32]) };
    if c.has_payout {
        outputs[1] = TxOutput { slot_index: c.payout_slot, amount: c.payout, owner: c.payout_owner };
    }
    let mut bitmap = 1u16 | output_bitmap_bit(0) | PAGED_SPEND_START_BIT | PAGED_SPEND_END_BIT | PAGED_SPEND_CONTRACT_BIT;
    if c.has_payout { bitmap |= output_bitmap_bit(1); }
    if c.terminal { bitmap |= PAGED_SPEND_TERMINAL_BIT; }
    let mut body = TxBody {
        epoch_anchor: [9u8; 32],
        fee: c.fee,
        input_owner: obj.root(),
        inputs,
        outputs,
        validity_bitmap: bitmap,
        is_coinbase: false,
    };
    let ctx = Context::from_body(&body, c.height, obj.deadline);
    let next = match integer_program::execute(&obj.program, obj.state, ctx) {
        Ok(n) => n,
        Err(e) => return Err(("Program".into(), format!("{e:?}"))),
    };
    body.outputs[0].owner = if c.terminal {
        obj.recipient_at(c.height)
    } else {
        obj.successor(next).root()
    };
    let page = match TxPage::new(body) {
        Ok(p) => p,
        Err(e) => return Err(("Page".into(), format!("{e:?}"))),
    };
    match obj.check_call(&page, c.height) {
        Ok(checked) => Ok((obj.successor(checked.next), retained)),
        Err(e) => Err((format!("{e:?}"), format!("{e:?}"))),
    }
}

fn run_sequence(opening_hex: &str, input_amount: u64, calls: &[Call]) -> Value {
    let bytes = hex::decode(opening_hex).expect("opening hex");
    let mut obj = match ObjectOpening::from_bytes(&bytes) {
        Ok(o) => o,
        Err(e) => return json!({"ok": false, "error": format!("{e:?}")}),
    };
    let mut amount = input_amount;
    let mut steps = Vec::new();
    for (i, c) in calls.iter().enumerate() {
        let before_state = integer_program::unpack_state(obj.state);
        match run_call(&obj, amount, c) {
            Ok((succ, retained)) => {
                let after_state = integer_program::unpack_state(succ.state);
                steps.push(json!({
                    "index": i,
                    "ok": true,
                    "height": c.height,
                    "terminal": c.terminal,
                    "fee": c.fee,
                    "payout": c.payout,
                    "has_payout": c.has_payout,
                    "retained": retained,
                    "state_before": [before_state[0], before_state[1]],
                    "state_after": [after_state[0], after_state[1]],
                }));
                obj = succ;
                amount = retained;
                if c.terminal { break; }
            }
            Err((kind, detail)) => {
                steps.push(json!({
                    "index": i,
                    "ok": false,
                    "error_kind": kind,
                    "error": detail,
                    "height": c.height,
                    "terminal": c.terminal,
                    "state_before": [before_state[0], before_state[1]],
                }));
                return json!({"ok": false, "failed_at": i, "steps": steps});
            }
        }
    }
    let final_state = integer_program::unpack_state(obj.state);
    json!({"ok": true, "steps": steps, "final_state": [final_state[0], final_state[1]], "final_amount": amount})
}

fn parse_calls(v: &Value) -> Vec<Call> {
    let mut calls = Vec::new();
    for c in v.as_array().expect("calls") {
        let payout_owner = c.get("payout_owner").and_then(|v| v.as_str()).map(addr_from_hex).unwrap_or(Address([0u8; 32]));
        calls.push(Call {
            height: c["height"].as_u64().unwrap(),
            terminal: c["terminal"].as_bool().unwrap(),
            fee: c["fee"].as_u64().unwrap(),
            payout: c.get("payout").and_then(|v| v.as_u64()).unwrap_or(0),
            has_payout: c.get("has_payout").and_then(|v| v.as_bool()).unwrap_or(false),
            payout_owner,
            input_slot: c.get("input_slot").and_then(|v| v.as_u64()).unwrap_or(1) as u32,
            input_creation_id: c.get("input_creation_id").and_then(|v| v.as_u64()).unwrap_or(7),
            retained_slot: c.get("retained_slot").and_then(|v| v.as_u64()).unwrap_or(2) as u32,
            payout_slot: c.get("payout_slot").and_then(|v| v.as_u64()).unwrap_or(3) as u32,
        });
    }
    calls
}

fn parse_opcode(s: &str) -> Opcode {
    match s {
        "keep" => Opcode::Keep,
        "move" => Opcode::Move,
        "add" => Opcode::Add,
        "subtract" => Opcode::Subtract,
        "min" => Opcode::Min,
        "max" => Opcode::Max,
        "less_than" => Opcode::LessThan,
        "equal" => Opcode::Equal,
        "assert_equal" => Opcode::AssertEqual,
        "assert_less_or_equal" => Opcode::AssertLessOrEqual,
        _ => panic!("bad opcode {s}"),
    }
}

fn parse_reg(s: &str) -> Register {
    match s {
        "state0" => Register::State0,
        "state1" => Register::State1,
        "scratch0" => Register::Scratch0,
        "scratch1" => Register::Scratch1,
        _ => panic!("bad reg {s}"),
    }
}

fn parse_operand(s: &str) -> Operand {
    match s {
        "state0" => Operand::State0,
        "state1" => Operand::State1,
        "scratch0" => Operand::Scratch0,
        "scratch1" => Operand::Scratch1,
        "immediate" => Operand::Immediate,
        "height" => Operand::Height,
        "fee" => Operand::Fee,
        "payout" => Operand::Payout,
        "retained" => Operand::Retained,
        "input_amount" => Operand::InputAmount,
        "before_deadline" => Operand::BeforeDeadline,
        "terminal" => Operand::Terminal,
        "has_payout" => Operand::HasPayout,
        "zero" => Operand::Zero,
        "one" => Operand::One,
        "after_deadline" => Operand::AfterDeadline,
        "payout_owner0" => Operand::PayoutOwner0,
        "payout_owner1" => Operand::PayoutOwner1,
        "payout_owner2" => Operand::PayoutOwner2,
        "payout_owner3" => Operand::PayoutOwner3,
        "input_creation_id" => Operand::InputCreationId,
        "input_slot" => Operand::InputSlot,
        "retained_slot" => Operand::RetainedSlot,
        "payout_slot" => Operand::PayoutSlot,
        _ => panic!("bad operand {s}"),
    }
}

fn parse_pred_source(s: &str) -> PredicateSource {
    match s {
        "always" => PredicateSource::Always,
        "before_deadline" => PredicateSource::BeforeDeadline,
        "terminal" => PredicateSource::Terminal,
        "has_payout" => PredicateSource::HasPayout,
        "scratch0" => PredicateSource::Scratch0,
        "scratch1" => PredicateSource::Scratch1,
        _ => panic!("bad predicate source {s}"),
    }
}

fn build_opening(req: &Value) -> Value {
    let template = req["template"].as_str().unwrap_or("");
    let o = match template {
        "refundable_payment" => refundable_payment(
            addr_from_hex(req["payer"].as_str().unwrap()),
            addr_from_hex(req["payee"].as_str().unwrap()),
            req["expiry_height"].as_u64().unwrap(),
            req["max_fee"].as_u64().unwrap(),
        ),
        "timelocked_vault" => timelocked_vault(
            addr_from_hex(req["owner"].as_str().unwrap()),
            req["unlock_height"].as_u64().unwrap(),
            req["max_fee"].as_u64().unwrap(),
        ),
        "allowance_wallet" => allowance_wallet(
            addr_from_hex(req["spending_key"].as_str().unwrap()),
            addr_from_hex(req["recovery_key"].as_str().unwrap()),
            req.get("payout_recipient").and_then(|v| v.as_str()).map(addr_from_hex),
            req["recover_at"].as_u64().unwrap(),
            req["max_fee"].as_u64().unwrap(),
            req["max_payout"].as_u64().unwrap(),
            req["min_retained"].as_u64().unwrap(),
        ),
        "period_budget_wallet" => {
            let terms = PeriodBudget {
                start_height: req["start_height"].as_u64().unwrap(),
                period_blocks: req["period_blocks"].as_u64().unwrap(),
                budget: req["budget"].as_u64().unwrap(),
                recover_at: req["recover_at"].as_u64().unwrap(),
                max_fee: req["max_fee"].as_u64().unwrap(),
                max_payout: req["max_payout"].as_u64().unwrap(),
                min_retained: req["min_retained"].as_u64().unwrap(),
            };
            match period_budget_wallet(
                addr_from_hex(req["spending_key"].as_str().unwrap()),
                addr_from_hex(req["recovery_key"].as_str().unwrap()),
                req.get("payout_recipient").and_then(|v| v.as_str()).map(addr_from_hex),
                terms,
            ) {
                Ok(o) => o,
                Err(e) => return json!({"error": format!("{e:?}")}),
            }
        }
        "recurring_payment" => {
            let terms = RecurringPayment {
                first_due_height: req["first_due_height"].as_u64().unwrap(),
                period_blocks: req["period_blocks"].as_u64().unwrap(),
                payment: req["payment"].as_u64().unwrap(),
                recover_at: req["recover_at"].as_u64().unwrap(),
                max_fee: req["max_fee"].as_u64().unwrap(),
            };
            match recurring_payment(
                addr_from_hex(req["payer"].as_str().unwrap()),
                addr_from_hex(req["payee"].as_str().unwrap()),
                terms,
            ) {
                Ok(o) => o,
                Err(e) => return json!({"error": format!("{e:?}")}),
            }
        }
        "tranche_vesting" => {
            let terms = TrancheVesting {
                first_unlock_height: req["first_unlock_height"].as_u64().unwrap(),
                period_blocks: req["period_blocks"].as_u64().unwrap(),
                tranche_amount: req["tranche_amount"].as_u64().unwrap(),
                mature_at: req["mature_at"].as_u64().unwrap(),
                max_fee: req["max_fee"].as_u64().unwrap(),
            };
            match tranche_vesting(
                addr_from_hex(req["beneficiary"].as_str().unwrap()),
                terms,
            ) {
                Ok(o) => o,
                Err(e) => return json!({"error": format!("{e:?}")}),
            }
        }
        "custom" => {
            let mut program = integer_program::EMPTY_PROGRAM;
            for (i, ins) in req["program"].as_array().unwrap().iter().enumerate() {
                let pred = &ins["predicate"];
                let p = if pred.is_null() {
                    Predicate::ALWAYS
                } else {
                    Predicate {
                        source: parse_pred_source(pred["source"].as_str().unwrap()),
                        inverted: pred.get("inverted").and_then(|v| v.as_bool()).unwrap_or(false),
                    }
                };
                let instr = Instruction::new(
                    parse_opcode(ins["opcode"].as_str().unwrap()),
                    parse_reg(ins["destination"].as_str().unwrap()),
                    parse_operand(ins["left"].as_str().unwrap()),
                    parse_operand(ins["right"].as_str().unwrap()),
                    ins.get("immediate").and_then(|v| v.as_u64()).unwrap_or(0),
                )
                .when(p);
                program[i] = instr.to_fields();
            }
            let st = req["state"].as_array().map(|a| (a[0].as_u64().unwrap(), a[1].as_u64().unwrap())).unwrap_or((0, 0));
            let modes = req["modes"].as_u64().unwrap_or(0) as u8;
            let mut o = ObjectOpening {
                program,
                state: integer_program::pack_state([st.0, st.1]),
                claim_authority: addr_from_hex(req["claim_authority"].as_str().unwrap()),
                recovery_authority: addr_from_hex(req["recovery_authority"].as_str().unwrap()),
                deadline: req["deadline_height"].as_u64().unwrap(),
                claim_recipient: addr_from_hex(req["claim_recipient"].as_str().unwrap()),
                recovery_recipient: addr_from_hex(req["recovery_recipient"].as_str().unwrap()),
                rules: ObjectRules {
                    max_fee: req["max_fee_micronoid"].as_u64().unwrap(),
                    min_retained: req["min_retained_micronoid"].as_u64().unwrap(),
                    max_payout: req["max_payout_micronoid"].as_u64().unwrap(),
                    modes,
                },
            };
            o.state = Block128(o.state.0);
            o
        }
        _ => return json!({"error": format!("unknown template {template}")}),
    };
    let bytes = match o.to_bytes() {
        Ok(b) => b,
        Err(e) => return json!({"error": format!("{e:?}")}),
    };
    let mut v = decode(&o);
    v["opening_hex"] = json!(hex::encode(&bytes));
    v["template"] = json!(template);
    v
}

fn main() {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).expect("stdin");
    let req: Value = serde_json::from_str(&input).expect("json");
    let cmd = req["cmd"].as_str().unwrap_or("");
    let resp = match cmd {
        "decode" => {
            let hexstr = req["opening_hex"].as_str().expect("opening_hex");
            let bytes = hex::decode(hexstr).expect("hex");
            match ObjectOpening::from_bytes(&bytes) {
                Ok(o) => decode(&o),
                Err(e) => json!({"error": format!("{e:?}")}),
            }
        }
        "build" => build_opening(&req),
        "run" => {
            let hexstr = req["opening_hex"].as_str().expect("opening_hex");
            let input_amount = req["input_amount"].as_u64().expect("input_amount");
            let calls = parse_calls(&req["calls"]);
            run_sequence(hexstr, input_amount, &calls)
        }
        _ => json!({"error": "unknown cmd"}),
    };
    println!("{}", serde_json::to_string(&resp).unwrap());
}
