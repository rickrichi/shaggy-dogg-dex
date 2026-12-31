import unittest

from positive_arbitrage import EDITABLE, ENTRY, parse_env, render, validate


class PositiveArbitrageConfigTest(unittest.TestCase):
    def valid(self):
        return {
            'ARB_MIN_NET_WEI_ETHEREUM': '3000000000000000',
            'ARB_MIN_NET_WEI_BASE': '50000000000000',
            'ARB_BACKRUN_MIN_NET_WEI': '300000000000000',
            'ARB_MAX_BRIBE_WEI': '50000000000000000',
            'ARB_DAILY_LOSS_LIMIT_WEI': '2000000000000000',
            'ARB_BID_FRACTION': '0.98', 'ARB_BACKRUN_BID_FRACTION': '0.992',
            'ARB_MAX_CONSECUTIVE_FAILURES': '5',
        }

    def test_valid_limits(self):
        self.assertEqual(validate(self.valid()), [])

    def test_zero_disabled_loss_limit_and_profit_floors_are_rejected(self):
        for key in ('ARB_DAILY_LOSS_LIMIT_WEI', 'ARB_BACKRUN_MIN_NET_WEI', 'ARB_MAX_BRIBE_WEI'):
            with self.subTest(key=key):
                self.assertTrue(validate({**self.valid(), key: '0'}))

    def test_nonfinite_or_full_profit_bids_are_rejected(self):
        for value in ('NaN', 'Infinity', '1', '0', '-0.2'):
            self.assertTrue(validate({**self.valid(), 'ARB_BID_FRACTION': value}))

    def test_economic_limits_are_integers_within_contract_bounds(self):
        for value in ('1.2', '-1', str(2**256), '1\nLIVE=1'):
            self.assertTrue(validate({**self.valid(), 'ARB_MAX_BRIBE_WEI': value}))
        self.assertTrue(validate({**self.valid(), 'ARB_MAX_CONSECUTIVE_FAILURES': '1001'}))

    def test_render_preserves_credentials_modes_and_unrelated_configuration(self):
        source = '# private config\r\nARB_MODE=live\r\nTEST_SECRET=placeholder\r\nARB_MAX_BRIBE_WEI=50\r\n'
        result = render(source, {'ARB_MAX_BRIBE_WEI': '20', 'ARB_MAX_CONSECUTIVE_FAILURES': '5'})
        self.assertIn('TEST_SECRET=placeholder\r\n', result)
        self.assertIn('ARB_MODE=live\r\n', result)
        self.assertEqual(parse_env(result)['ARB_MAX_BRIBE_WEI'], '20')
        self.assertNotIn('ARB_MODE', EDITABLE)
        with self.assertRaises(ValueError):
            render(source, {'ARB_MODE': 'live'})
        with self.assertRaises(ValueError):
            render(source, {'ARB_MAX_BRIBE_WEI': '1\nARB_MODE=live'})

    def test_entry_targets_active_service_bundle(self):
        self.assertEqual(ENTRY, '/app/services/arb/dist/arb.mjs')

    def test_backrun_builders_validates_registered_exact_case_names(self):
        valid_builders = 'flashbots,Titan,beaverbuild.org,Quasar,rsync,bloXroute,Eureka,JetBuilder,Bombora'
        self.assertEqual(validate({**self.valid(), 'ARB_BACKRUN_BUILDERS': valid_builders}), [])
        # Wrong case ('titan' vs 'Titan'), unknown builder, duplicates, and newline injection fail
        for bad in ('titan,flashbots', 'flashbots,deprecated-xyz', 'Titan,Titan', 'Titan\nARB_MODE=live'):
            with self.subTest(bad=bad):
                self.assertTrue(validate({**self.valid(), 'ARB_BACKRUN_BUILDERS': bad}))

    def test_duplicate_financial_settings_fail_instead_of_choosing_one(self):
        with self.assertRaises(ValueError):
            parse_env('ARB_MAX_BRIBE_WEI=1\nARB_MAX_BRIBE_WEI=2\n')


if __name__ == '__main__':
    unittest.main()
