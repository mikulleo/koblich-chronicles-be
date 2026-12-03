import * as migration_20250501_080151 from './20250501_080151';
import * as migration_20250626_223208 from './20250626_223208';
import * as migration_20260316_performance_indexes from './20260316_performance_indexes';
import * as migration_20260320_123606 from './20260320_123606';
import * as migration_20260325_222051 from './20260325_222051';
import * as migration_20260325_add_country_to_users from './20260325_add_country_to_users';
import * as migration_20260616_120000_update_mindset_model_ids from './20260616_120000_update_mindset_model_ids';
import * as migration_20260726_083949_add_did_not_trade_to_trades from './20260726_083949_add_did_not_trade_to_trades';
import * as migration_20260726_090236_add_trade_submissions from './20260726_090236_add_trade_submissions';
import * as migration_20260727_194255_add_gym_activity from './20260727_194255_add_gym_activity';
import * as migration_20260803_090000_update_mindset_model_ids_claude_5 from './20260803_090000_update_mindset_model_ids_claude_5';
import * as migration_20260807_110351_add_ticker_exchange_currency from './20260807_110351_add_ticker_exchange_currency';
import * as migration_20260807_122405_add_ticker_market from './20260807_122405_add_ticker_market';
import * as migration_20260814_100000_add_pattern_tags_to_evaluations from './20260814_100000_add_pattern_tags_to_evaluations';
import * as migration_20260824_100000_add_break_even_secured_to_trades from './20260824_100000_add_break_even_secured_to_trades';
import * as migration_20261110_100000_add_action_journal from './20261110_100000_add_action_journal';
import * as migration_20261111_100000_add_gratitude_journal from './20261111_100000_add_gratitude_journal';
import * as migration_20261111_120000_add_pre_market_notes_three_ps from './20261111_120000_add_pre_market_notes_three_ps';
import * as migration_20261116_100000_update_mindset_model_ids_claude_5_5 from './20261116_100000_update_mindset_model_ids_claude_5_5';
import * as migration_20261130_100000_add_membership from './20261130_100000_add_membership';
import * as migration_20261201_100000_add_founding_member_price from './20261201_100000_add_founding_member_price';
import * as migration_20261201_200000_qa_answer_within_days from './20261201_200000_qa_answer_within_days';
import * as migration_20261203_100000_open_session_survey from './20261203_100000_open_session_survey';

export const migrations = [
  {
    up: migration_20250501_080151.up,
    down: migration_20250501_080151.down,
    name: '20250501_080151',
  },
  {
    up: migration_20250626_223208.up,
    down: migration_20250626_223208.down,
    name: '20250626_223208',
  },
  {
    up: migration_20260316_performance_indexes.up,
    down: migration_20260316_performance_indexes.down,
    name: '20260316_performance_indexes',
  },
  {
    up: migration_20260320_123606.up,
    down: migration_20260320_123606.down,
    name: '20260320_123606',
  },
  {
    up: migration_20260325_222051.up,
    down: migration_20260325_222051.down,
    name: '20260325_222051',
  },
  {
    up: migration_20260325_add_country_to_users.up,
    down: migration_20260325_add_country_to_users.down,
    name: '20260325_add_country_to_users',
  },
  {
    up: migration_20260616_120000_update_mindset_model_ids.up,
    down: migration_20260616_120000_update_mindset_model_ids.down,
    name: '20260616_120000_update_mindset_model_ids',
  },
  {
    up: migration_20260726_083949_add_did_not_trade_to_trades.up,
    down: migration_20260726_083949_add_did_not_trade_to_trades.down,
    name: '20260726_083949_add_did_not_trade_to_trades',
  },
  {
    up: migration_20260726_090236_add_trade_submissions.up,
    down: migration_20260726_090236_add_trade_submissions.down,
    name: '20260726_090236_add_trade_submissions',
  },
  {
    up: migration_20260727_194255_add_gym_activity.up,
    down: migration_20260727_194255_add_gym_activity.down,
    name: '20260727_194255_add_gym_activity',
  },
  {
    up: migration_20260803_090000_update_mindset_model_ids_claude_5.up,
    down: migration_20260803_090000_update_mindset_model_ids_claude_5.down,
    name: '20260803_090000_update_mindset_model_ids_claude_5',
  },
  {
    up: migration_20260807_110351_add_ticker_exchange_currency.up,
    down: migration_20260807_110351_add_ticker_exchange_currency.down,
    name: '20260807_110351_add_ticker_exchange_currency',
  },
  {
    up: migration_20260807_122405_add_ticker_market.up,
    down: migration_20260807_122405_add_ticker_market.down,
    name: '20260807_122405_add_ticker_market'
  },
  {
    up: migration_20260814_100000_add_pattern_tags_to_evaluations.up,
    down: migration_20260814_100000_add_pattern_tags_to_evaluations.down,
    name: '20260814_100000_add_pattern_tags_to_evaluations',
  },
  {
    up: migration_20260824_100000_add_break_even_secured_to_trades.up,
    down: migration_20260824_100000_add_break_even_secured_to_trades.down,
    name: '20260824_100000_add_break_even_secured_to_trades',
  },
  {
    up: migration_20261110_100000_add_action_journal.up,
    down: migration_20261110_100000_add_action_journal.down,
    name: '20261110_100000_add_action_journal',
  },
  {
    up: migration_20261111_100000_add_gratitude_journal.up,
    down: migration_20261111_100000_add_gratitude_journal.down,
    name: '20261111_100000_add_gratitude_journal',
  },
  {
    up: migration_20261111_120000_add_pre_market_notes_three_ps.up,
    down: migration_20261111_120000_add_pre_market_notes_three_ps.down,
    name: '20261111_120000_add_pre_market_notes_three_ps',
  },
  {
    up: migration_20261116_100000_update_mindset_model_ids_claude_5_5.up,
    down: migration_20261116_100000_update_mindset_model_ids_claude_5_5.down,
    name: '20261116_100000_update_mindset_model_ids_claude_5_5',
  },
  {
    up: migration_20261130_100000_add_membership.up,
    down: migration_20261130_100000_add_membership.down,
    name: '20261130_100000_add_membership',
  },
  {
    up: migration_20261201_100000_add_founding_member_price.up,
    down: migration_20261201_100000_add_founding_member_price.down,
    name: '20261201_100000_add_founding_member_price',
  },
  {
    up: migration_20261201_200000_qa_answer_within_days.up,
    down: migration_20261201_200000_qa_answer_within_days.down,
    name: '20261201_200000_qa_answer_within_days',
  },
  {
    up: migration_20261203_100000_open_session_survey.up,
    down: migration_20261203_100000_open_session_survey.down,
    name: '20261203_100000_open_session_survey',
  },
];
