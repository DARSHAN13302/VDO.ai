import unittest
from modes import build_explanation_plan, build_security_review_plan

class UserSelectableModeTests(unittest.TestCase):
    def test_plain_language_is_user_selected_and_not_inferred(self):
        plan = build_explanation_plan(["plain_language", "everyday_practical"])
        self.assertEqual(plan["status"], "presentation_plan_only")
        self.assertIn("Do not infer literacy", plan["personal_inference_policy"])

    def test_data_visualization_mode_exists(self):
        plan = build_explanation_plan(["data_visualization_literate"])
        self.assertIn("axes and scales", plan["selected_modes"][0]["features"])

    def test_expert_and_introductory_modes_can_be_combined(self):
        plan = build_explanation_plan(["introductory_reader", "expert_specialist"])
        self.assertEqual(len(plan["selected_modes"]), 2)

    def test_unknown_explanation_mode_rejected(self):
        with self.assertRaises(ValueError):
            build_explanation_plan(["illiterate_person"])

    def test_defensive_abuse_review_excludes_operational_harm(self):
        plan = build_security_review_plan("defensive_abuse_case")
        self.assertTrue(any("operational attack instructions" in x for x in plan["disallowed_outputs"]))

    def test_cryptographic_access_requires_authorized_key(self):
        plan = build_security_review_plan("authorized_cryptographic_access")
        self.assertIn("documented authorization and valid key", plan["required_conditions"])
        self.assertTrue(any("DRM circumvention" in x for x in plan["disallowed_outputs"]))

if __name__ == "__main__":
    unittest.main()
