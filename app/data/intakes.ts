// Synthetic async-telehealth intakes. All people, numbers and histories are invented.
// Phone numbers use the 555-01xx fictional range.
export type Intake = {
  id: string;
  submittedAt: string;
  visitType: string;
  text: string;
};

export const INTAKES: Intake[] = [
  {
    id: "intake-maya",
    submittedAt: "2026-12-14T08:12:00-05:00",
    visitType: "Urinary symptoms",
    text: `Name: Maya Chen
Date of birth: 03/22/1997
Sex assigned at birth: Female
Mobile: (212) 555-0141
Email: maya.chen@example.com

What brings you in today?
Burning when I pee and I feel like I have to go constantly, started 2 days ago. No fever, no back pain. I've had a UTI once before in college and this feels exactly the same.

Could you be pregnant? No - I have an IUD.

Allergies: Sulfa drugs - I broke out in hives from Bactrim a few years ago.

Current medications: sertraline 50 mg once a day. Sometimes ibuprofen for cramps.

Medical conditions: anxiety, otherwise healthy.

Anything else? I'd prefer something I can pick up today near Union Square.`,
  },
  {
    id: "intake-robert",
    submittedAt: "2026-12-14T08:40:00-05:00",
    visitType: "Medication refill",
    text: `Name: Robert Haines
DOB: 1959-07-08
Sex: Male
Mobile: 212-555-0157

Reason for visit: Need a refill on my cholesterol pill, atorvastatin 40 mg, I take one every night. Running out on Friday.

Current medications: atorvastatin 40 mg nightly, metformin 500 mg twice a day. Urgent care started me on clarithromycin 500 mg twice a day on Monday for a sinus infection, I have 6 days left.

Allergies: none that I know of.

Conditions: high cholesterol, type 2 diabetes (A1c was 6.8 in the fall).

Any muscle pain, weakness, or dark urine? A little achy in my legs this week but I figured it's from the sinus thing.`,
  },
  {
    id: "intake-priya",
    submittedAt: "2026-12-14T09:05:00-05:00",
    visitType: "Urinary symptoms",
    text: `Name: Priya Raman
Date of birth: 11/30/1991
Sex: F
Cell: +1 (917) 555-0163

What's going on? Painful urination since yesterday, some lower belly pressure. No fever.

Could you be pregnant? Not sure honestly, my period is about a week late. Haven't taken a test.

Allergies: Penicillin - my throat swelled up as a kid, had to go to the ER.

Medications: none regularly. Took a couple of Tylenol.

Medical history: nothing major.`,
  },
  {
    id: "intake-daniel",
    submittedAt: "2026-12-14T09:31:00-05:00",
    visitType: "Cold sores",
    text: `Name: Daniel Okafor
DOB: 02/14/1985
Sex: Male
Phone: (646) 555-0129

Reason: I get cold sores 3-4 times a year and I can feel one starting on my lip right now (tingling since this morning). My old doctor used to give me valacyclovir, the 1 gram pills, take 2 then 2 more 12 hours later. That works great.

Medications: lisinopril 10 mg daily for blood pressure.

Allergies: NKDA

Conditions: high blood pressure. Kidneys are fine as far as I know.`,
  },
  {
    id: "intake-ellie",
    submittedAt: "2026-12-14T10:02:00-05:00",
    visitType: "Cold sores",
    text: `Name: Ellie Brooks
DOB: 2002-05-19
Sex: Female
Mobile: 718-555-0118

Reason: cold sore on my lip, 2nd one this year. Friend said there's a pill for it?

Allergies: idk, i think something made me itchy once

Meds: (left blank)

Conditions: (left blank)`,
  },
];

export const intakeById = (id: string) => INTAKES.find((i) => i.id === id);

/** The name the patient typed on the form, for display before the agent has read it. */
export const intakeName = (i: Intake) => i.text.match(/Name:\s*(.+)/)?.[1]?.trim() ?? i.id;
