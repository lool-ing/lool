-- Authored for lool. Not ported from upstream.
import Mathlib

/-!
# Minimum number of equal neighbours over all orderings of a multiset

`adj l` counts adjacent equal pairs ("same-club neighbours") in `l`, and
`M l` is the largest multiplicity of any element of `l`. We prove that the
minimum of `adj` over all permutations of `l` is `2 * M l - l.length - 1`
(truncated subtraction on ℕ, i.e. `max 0 (2M - n - 1)`).
-/

open List

namespace MinAdj

variable {α : Type*} [DecidableEq α]

/-- number of same-club neighbours: adjacent equal pairs -/
def adj (l : List α) : ℕ := (l.zip l.tail).countP (fun p => p.1 = p.2)

/-- the largest multiplicity of any element of `l` (0 for the empty list) -/
def M (l : List α) : ℕ := l.toFinset.sup (fun x => l.count x)

/-! ## Basic facts about `adj` and `M` -/

@[simp] lemma adj_nil : adj ([] : List α) = 0 := by simp [adj]

@[simp] lemma adj_singleton (x : α) : adj [x] = 0 := by simp [adj]

lemma adj_cons_cons (x y : α) (l : List α) :
    adj (x :: y :: l) = (if x = y then 1 else 0) + adj (y :: l) := by
  simp only [adj, tail_cons, zip_cons_cons, countP_cons, decide_eq_true_eq]
  omega

lemma adj_cons_replicate (c : α) : ∀ k, adj (c :: replicate k c) = k
  | 0 => by simp
  | k + 1 => by rw [replicate_succ, adj_cons_cons, adj_cons_replicate c k]; simp; omega

lemma count_add_count_le {b c : α} (h : b ≠ c) : ∀ m : List α, m.count b + m.count c ≤ m.length
  | [] => by simp
  | x :: m => by
    have := count_add_count_le h m
    simp only [count_cons, beq_iff_eq, length_cons]
    split_ifs <;> simp_all <;> omega

lemma count_le_M (l : List α) (x : α) : l.count x ≤ M l := by
  by_cases hx : x ∈ l
  · exact Finset.le_sup (f := fun x => l.count x) (mem_toFinset.2 hx)
  · simp [count_eq_zero_of_not_mem hx]

lemma exists_count_eq_M (l : List α) (hl : l ≠ []) : ∃ a ∈ l, l.count a = M l := by
  obtain ⟨a, ha, h⟩ :=
    Finset.exists_mem_eq_sup l.toFinset ((toFinset_nonempty_iff l).2 hl) (fun x => l.count x)
  exact ⟨a, mem_toFinset.1 ha, h.symm⟩

/-! ## Lower bound -/

/-- The invariant behind the lower bound, symmetric in both ends: every element that is
not `a`, and each end of the word that is not `a`, "uses up" one slot. -/
lemma key (a : α) : ∀ (x : α) (w : List α),
    2 * (x :: w).count a + (if x = a then 0 else 1)
        + (if (x :: w).getLast? = some a then 0 else 1)
      ≤ adj (x :: w) + (x :: w).length + 1
  | x, [] => by
    simp only [count_cons, count_nil, beq_iff_eq, getLast?_singleton, Option.some.injEq,
      adj_singleton, length_cons, length_nil]
    split_ifs <;> omega
  | y, x :: w => by
    have ih := key a x w
    rw [adj_cons_cons, getLast?_cons_cons]
    simp only [count_cons, beq_iff_eq, length_cons] at ih ⊢
    split_ifs at ih ⊢ <;> simp_all <;> omega

lemma two_count_le (a : α) : ∀ w : List α, 2 * w.count a ≤ adj w + w.length + 1
  | [] => by simp
  | x :: w => by have := key a x w; omega

/-- **Theorem 1 (lower bound).** Every ordering of `l` has at least
`2 * M l - l.length - 1` same-club neighbours. -/
theorem lower_bound (l : List α) : ∀ l', l' ~ l → 2 * M l - l.length - 1 ≤ adj l' := by
  intro l' h
  rcases eq_or_ne l [] with rfl | hl
  · simp [M]
  obtain ⟨a, -, ha⟩ := exists_count_eq_M l hl
  have := two_count_le a l'
  rw [h.count_eq, h.length_eq] at this
  omega

/-! ## Achievability -/

/-- Strengthened achievability statement for the induction: for every most-frequent
element `c` of `m` there is an optimal arrangement that starts with `c`. -/
theorem exists_arrangement : ∀ (n : ℕ) (m : List α) (c : α), m.length = n → c ∈ m →
    (∀ x, m.count x ≤ m.count c) →
    ∃ t, (c :: t) ~ m ∧ adj (c :: t) = 2 * m.count c - m.length - 1 := by
  intro n
  induction n using Nat.strong_induction_on with
  | _ n ih =>
  intro m c hn hc hmax
  have hlen : 0 < m.length := length_pos_of_mem hc
  by_cases hall : ∀ x ∈ m, x = c
  · -- every element is `c`: the only arrangement is `c, c, …, c`
    have hm : m = c :: replicate (m.length - 1) c := by
      rw [← replicate_succ, Nat.sub_add_cancel hlen]
      exact eq_replicate_iff.2 ⟨rfl, hall⟩
    refine ⟨replicate (m.length - 1) c, hm ▸ Perm.refl _, ?_⟩
    rw [hm, adj_cons_replicate, count_cons_self, count_replicate_self, length_cons,
      length_replicate]
    omega
  simp only [not_forall] at hall
  obtain ⟨b0, hb0m, hb0c⟩ := hall
  -- `b`: a most frequent element other than `c`
  obtain ⟨b, hbS, hbmax⟩ := Finset.exists_max_image (m.toFinset.erase c) (fun x => m.count x)
    ⟨b0, by simp [hb0m, hb0c]⟩
  simp only [Finset.mem_erase, mem_toFinset] at hbS
  obtain ⟨hbc, hbm⟩ := hbS
  have hbmax' : ∀ x, x ≠ c → m.count x ≤ m.count b := fun x hx => by
    by_cases hxm : x ∈ m
    · exact hbmax x (by simp [hx, hxm])
    · simp [count_eq_zero_of_not_mem hxm]
  have hsum := count_add_count_le hbc m
  have hbc_le := hmax b
  have hbpos : 0 < m.count b := count_pos_iff.2 hbm
  by_cases hcase : m.count c ≤ m.count b + 1
  · -- some other club is (almost) as big: put `c` first, then an optimal arrangement
    -- of the rest that starts with `b`; both sides of the formula are 0.
    have hb' : b ∈ m.erase c := (mem_erase_of_ne hbc).2 hbm
    obtain ⟨t, hp, hadj⟩ := ih (m.length - 1) (by omega) (m.erase c) b
      (length_erase_of_mem hc) hb' (fun x => by
        by_cases hx : x = c
        · subst hx; rw [count_erase_self, count_erase_of_ne hbc]; omega
        · rw [count_erase_of_ne hx, count_erase_of_ne hbc]; exact hbmax' x hx)
    refine ⟨b :: t, (hp.cons c).trans (perm_cons_erase hc).symm, ?_⟩
    have h1 := length_erase_of_mem hc
    have h2 := count_erase_of_ne hbc (l := m)
    rw [adj_cons_cons, hadj]
    simp only [Ne.symm hbc, ite_false]
    omega
  · -- `c` is strictly the biggest by at least 2: start with `c, b`, then an optimal
    -- arrangement of the rest that starts with `c` again.
    have hb' : b ∈ m.erase c := (mem_erase_of_ne hbc).2 hbm
    have hcnt : ((m.erase c).erase b).count c = m.count c - 1 := by
      rw [count_erase_of_ne (Ne.symm hbc), count_erase_self]
    have hc'' : c ∈ (m.erase c).erase b := count_pos_iff.1 (by omega)
    have hlen'' : ((m.erase c).erase b).length = m.length - 2 := by
      rw [length_erase_of_mem hb', length_erase_of_mem hc]; omega
    obtain ⟨t, hp, hadj⟩ := ih (m.length - 2) (by omega) ((m.erase c).erase b) c
      hlen'' hc'' (fun x => by
        rw [hcnt]
        by_cases hx : x = c
        · subst hx; omega
        by_cases hxb : x = b
        · subst hxb; rw [count_erase_self, count_erase_of_ne hx]; omega
        · rw [count_erase_of_ne hxb, count_erase_of_ne hx]; have := hbmax' x hx; omega)
    refine ⟨b :: c :: t,
      (((hp.cons b).trans (perm_cons_erase hb').symm).cons c).trans (perm_cons_erase hc).symm, ?_⟩
    rw [adj_cons_cons, adj_cons_cons, hadj, hcnt, hlen'']
    simp only [Ne.symm hbc, hbc, ite_false]
    omega

/-- **Theorem 2 (achievability).** Some ordering of `l` has exactly
`2 * M l - l.length - 1` same-club neighbours. -/
theorem achievable (l : List α) : ∃ l', l' ~ l ∧ adj l' = 2 * M l - l.length - 1 := by
  rcases eq_or_ne l [] with rfl | hl
  · exact ⟨[], Perm.refl _, by simp [M]⟩
  obtain ⟨a, ha, hM⟩ := exists_count_eq_M l hl
  obtain ⟨t, hp, hadj⟩ := exists_arrangement _ l a rfl ha (fun x => hM ▸ count_le_M l x)
  exact ⟨a :: t, hp, hM ▸ hadj⟩

/-! ## Main theorem -/

/-- **Theorem 3.** The minimum of `adj` over all orderings of `l` is `2 * M l - l.length - 1`:
no ordering does better, and some ordering attains it. -/
theorem min_adj (l : List α) :
    (∀ l', l' ~ l → 2 * M l - l.length - 1 ≤ adj l') ∧
    (∃ l', l' ~ l ∧ adj l' = 2 * M l - l.length - 1) :=
  ⟨lower_bound l, achievable l⟩

/-- The same as a least element of the set of achievable neighbour counts. -/
theorem min_adj_isLeast (l : List α) :
    IsLeast {k | ∃ l', l' ~ l ∧ adj l' = k} (2 * M l - l.length - 1) :=
  ⟨achievable l, by rintro _ ⟨l', h, rfl⟩; exact lower_bound l l' h⟩

/-- The same as an `sInf` equality. -/
theorem min_adj_sInf (l : List α) :
    sInf {k | ∃ l', l' ~ l ∧ adj l' = k} = 2 * M l - l.length - 1 :=
  (min_adj_isLeast l).csInf_eq

/-- The same with the formula written over ℤ as `max 0 (2M - n - 1)`. -/
theorem min_adj_int (l : List α) :
    IsLeast {k : ℤ | ∃ l', l' ~ l ∧ (adj l' : ℤ) = k}
      (max 0 (2 * (M l : ℤ) - l.length - 1)) := by
  constructor
  · obtain ⟨l', h, hadj⟩ := achievable l
    exact ⟨l', h, by rw [hadj]; omega⟩
  · rintro _ ⟨l', h, rfl⟩
    have := lower_bound l l' h
    omega

/-! ## A majority club does not force a same-club neighbour -/

/-- `[0, 1, 0]`: club 0 has 2 of 3 members (more than half), yet no two neighbours share
a club. -/
theorem majority_example : M [0, 1, 0] = 2 ∧ [0, 1, 0].length < 2 * M [0, 1, 0] ∧
    adj [0, 1, 0] = 0 := by
  decide

/-- So "the minimum is > 0 whenever one club has more than half the class" is false. -/
theorem majority_does_not_force_neighbours :
    ¬ ∀ l : List ℕ, l.length < 2 * M l → ∀ l', l' ~ l → 0 < adj l' := by
  intro h
  have := h [0, 1, 0] majority_example.2.1 [0, 1, 0] (Perm.refl _)
  rw [majority_example.2.2] at this
  exact absurd this (lt_irrefl 0)

end MinAdj
