-- Authored for lool. Not ported from upstream.
import MinAdj.Basic

/-!
# Fixed seams

An optional fixed letter `b` sits before the arrangement and an optional fixed letter `e`
after it; the cost of an arrangement `l'` is `adj (b.toList ++ l' ++ e.toList)`.
The minimum over `l' ~ l` is `max 0 (max over a of (demand a - n - 1))` where
`demand a = 2 * count a l + [b = some a] + [e = some a]` and `n = l.length`.
-/

open List

namespace MinAdj

variable {α : Type*} [DecidableEq α]

/-- `2 * count a l`, plus one for each seam that is `a`. -/
def demand (b e : Option α) (l : List α) (a : α) : ℕ :=
  2 * l.count a + (if b = some a then 1 else 0) + (if e = some a then 1 else 0)

/-- `max 0 (max over a of (demand a - n - 1))`. The sup runs over every letter that occurs
(`demand` is 0 for all others), and truncated subtraction gives the `max 0`. -/
def seamOpt (b e : Option α) (l : List α) : ℕ :=
  (b.toList ++ l ++ e.toList).toFinset.sup (demand b e l) - l.length - 1

/-! ## `seamOpt` really is `max 0 (max over a of (demand a - n - 1))` -/

theorem demand_le_seamOpt (b e : Option α) (l : List α) (a : α) :
    demand b e l a - l.length - 1 ≤ seamOpt b e l := by
  unfold seamOpt
  by_cases ha : a ∈ (b.toList ++ l ++ e.toList).toFinset
  · have := Finset.le_sup (f := demand b e l) ha
    omega
  · simp only [mem_toFinset, mem_append, Option.mem_toList, not_or] at ha
    obtain ⟨⟨hb, hl⟩, he⟩ := ha
    simp [demand, hb, he, count_eq_zero_of_not_mem hl]

theorem seamOpt_attained (b e : Option α) (l : List α) :
    seamOpt b e l = 0 ∨ ∃ a, seamOpt b e l = demand b e l a - l.length - 1 := by
  rcases (b.toList ++ l ++ e.toList).toFinset.eq_empty_or_nonempty with h | h
  · left; unfold seamOpt; rw [h]; simp
  · right
    obtain ⟨a, -, ha⟩ := Finset.exists_mem_eq_sup _ h (demand b e l)
    exact ⟨a, by rw [seamOpt, ha]⟩

/-! ## Lower bound with seams -/

lemma key' (a : α) (x : α) (w : List α) :
    2 * (x :: w).count a + (if x = a then 0 else 1)
      + (if (x :: w).getLast? = some a then 0 else 1) ≤ adj (x :: w) + w.length + 2 := by
  have := key a x w
  simp only [length_cons] at this
  omega

/-- **Seam lower bound, per letter.** -/
theorem seam_demand_le (b e : Option α) (l : List α) (a : α) :
    ∀ l', l' ~ l → demand b e l a ≤ adj (b.toList ++ l' ++ e.toList) + l.length + 1 := by
  intro l' h
  unfold demand
  rw [← h.count_eq, ← h.length_eq]
  cases b with
  | none =>
    cases e with
    | none => simpa using two_count_le a l'
    | some z =>
      rcases eq_or_ne l' [] with rfl | hne
      · simp only [Option.toList_none, Option.toList_some, nil_append, adj_singleton,
          count_nil, length_nil, reduceCtorEq, ↓reduceIte, Option.some.injEq]
        split_ifs <;> omega
      obtain ⟨x, w, rfl⟩ := exists_cons_of_ne_nil hne
      have k := key' a x (w ++ [z])
      rw [← cons_append, getLast?_concat] at k
      simp only [Option.toList_none, Option.toList_some, nil_append, count_append, count_cons,
        count_nil, beq_iff_eq, Option.some.injEq, reduceCtorEq, ↓reduceIte, length_cons,
        length_append, length_nil] at k ⊢
      split_ifs at k ⊢ <;> omega
  | some x =>
    cases e with
    | none =>
      have k := key a x l'
      simp only [Option.toList_none, Option.toList_some, append_nil, singleton_append,
        count_cons, beq_iff_eq, Option.some.injEq, reduceCtorEq, ↓reduceIte, length_cons] at k ⊢
      split_ifs at k ⊢ <;> omega
    | some z =>
      have k := key' a x (l' ++ [z])
      rw [← cons_append, getLast?_concat] at k
      simp only [Option.toList_some, cons_append, nil_append, count_append, count_cons,
        count_nil, beq_iff_eq, Option.some.injEq, length_cons, length_append, length_nil] at k ⊢
      split_ifs at k ⊢ <;> omega

/-- **Seam lower bound.** -/
theorem seam_lower_bound (b e : Option α) (l : List α) :
    ∀ l', l' ~ l → seamOpt b e l ≤ adj (b.toList ++ l' ++ e.toList) := by
  intro l' h
  rcases seamOpt_attained b e l with h0 | ⟨a, ha⟩
  · omega
  · have := seam_demand_le b e l a l' h
    omega

/-! ## Achievability with seams -/

lemma adj_seam_cons (b : Option α) (y : α) (r : List α) :
    adj (b.toList ++ y :: r) = (if b = some y then 1 else 0) + adj (y :: r) := by
  cases b with
  | none => simp
  | some x => simp [adj_cons_cons]

/-- Greedy from the left: `e` stays fixed, the placed letter becomes the new left seam. -/
theorem seam_exists (e : Option α) : ∀ (n : ℕ) (b : Option α) (l : List α), l.length = n →
    ∃ l', l' ~ l ∧ adj (b.toList ++ l' ++ e.toList) ≤ seamOpt b e l
  | 0, b, l, hn => by
    rw [length_eq_zero_iff] at hn
    subst hn
    refine ⟨[], Perm.refl _, ?_⟩
    cases b with
    | none => cases e <;> simp
    | some x =>
      cases e with
      | none => simp
      | some z =>
        by_cases hxz : x = z
        · subst hxz
          have := demand_le_seamOpt (some x) (some x) [] x
          simp only [demand, count_nil, ite_true, length_nil] at this
          simp only [Option.toList_some, append_nil, singleton_append, adj_cons_cons, ite_true,
            adj_singleton]
          omega
        · simp [adj_cons_cons, hxz]
  | n + 1, b, l, hn => by
    have hne : l ≠ [] := by rintro rfl; simp at hn
    -- the letter `y` placed first, with its properties
    obtain ⟨y, hyl, hy⟩ : ∃ y ∈ l,
        (b ≠ some y ∧ ∀ a ∈ l, b ≠ some a → demand b e l a ≤ demand b e l y) ∨
        (b = some y ∧ ∀ a ∈ l, a = y) := by
      by_cases hS : ∃ a ∈ l, b ≠ some a
      · obtain ⟨a0, ha0, hb0⟩ := hS
        obtain ⟨y, hyS, hymax⟩ := Finset.exists_max_image
          (l.toFinset.filter (fun a => b ≠ some a)) (demand b e l) ⟨a0, by simp [ha0, hb0]⟩
        simp only [Finset.mem_filter, mem_toFinset] at hyS
        exact ⟨y, hyS.1, Or.inl ⟨hyS.2, fun a ha hba => hymax a (by simp [ha, hba])⟩⟩
      · simp only [not_exists, not_and, not_not] at hS
        obtain ⟨y, hyl⟩ := exists_mem_of_ne_nil l hne
        exact ⟨y, hyl, Or.inr ⟨hS y hyl, fun a ha => by
          have := (hS a ha).symm.trans (hS y hyl); simpa using this⟩⟩
    have hlen1 : (l.erase y).length = n := by rw [length_erase_of_mem hyl]; omega
    obtain ⟨l'', hp, hadj⟩ := seam_exists e n (some y) (l.erase y) hlen1
    refine ⟨y :: l'', (hp.cons y).trans (perm_cons_erase hyl).symm, ?_⟩
    rw [append_assoc, cons_append, adj_seam_cons, ← singleton_append, ← Option.toList_some,
      ← append_assoc]
    -- the value after placing `y` is attained by some letter `z`
    rcases seamOpt_attained (some y) e (l.erase y) with h0 | ⟨z, hz⟩
    · rw [h0] at hadj
      rcases hy with ⟨hby, -⟩ | ⟨hby, hall⟩
      · simp only [hby, ite_false]; omega
      · -- all of `l` is `y`, so `demand y` is large
        have hc : l.count y = n + 1 := hn ▸ count_eq_length.2 (fun a ha => (hall a ha).symm)
        have := demand_le_seamOpt b e l y
        simp only [demand, hby, ite_true, hc, hn] at this ⊢
        omega
    rw [hz, hlen1] at hadj
    have hcz : (l.erase y).count z = l.count z - (if z = y then 1 else 0) := by
      by_cases hzy : z = y
      · subst hzy; simp [count_erase_self]
      · simp [count_erase_of_ne hzy, hzy]
    have hcy : 0 < l.count y := count_pos_iff.2 hyl
    simp only [demand, hcz, Option.some.injEq] at hadj
    rcases hy with ⟨hby, hymax⟩ | ⟨hby, hall⟩
    · simp only [hby, ite_false, zero_add]
      by_cases hzy : z = y
      · subst hzy
        have := demand_le_seamOpt b e l z
        simp only [demand, hby, ite_false, ite_true, hn] at this hadj
        omega
      by_cases hbz : b = some z
      · subst hbz
        have := demand_le_seamOpt (some z) e l z
        simp only [demand, ite_true, hn, hzy, ite_false, Ne.symm hzy] at this hadj
        omega
      by_cases hzl : z ∈ l
      · have hmz := hymax z hzl hbz
        have hsum := count_add_count_le hzy l
        have := demand_le_seamOpt b e l y
        have he : (if e = some z then 1 else 0) + (if e = some y then 1 else 0) ≤ 1 := by
          split_ifs with h1 h2 <;> simp_all
        simp only [demand, hbz, hby, ite_false, hn, hzy, Ne.symm hzy] at this hadj hmz
        omega
      · simp only [count_eq_zero_of_not_mem hzl, hzy, Ne.symm hzy, ite_false] at hadj
        split_ifs at hadj <;> omega
    · simp only [hby, ite_true]
      have hc : l.count y = n + 1 := hn ▸ count_eq_length.2 (fun a ha => (hall a ha).symm)
      have := demand_le_seamOpt b e l y
      simp only [demand, hby, ite_true, hc, hn] at this
      by_cases hzy : z = y
      · subst hzy
        simp only [ite_true, hc] at hadj
        omega
      · have hz0 : l.count z = 0 := count_eq_zero_of_not_mem (fun h => hzy (hall z h))
        simp only [hz0, hzy, Ne.symm hzy, ite_false] at hadj
        split_ifs at hadj this <;> omega

/-- **Seam theorem.** The minimum of `adj (b.toList ++ l' ++ e.toList)` over all orderings
`l'` of `l` is `seamOpt b e l = max 0 (max over a of (demand a - n - 1))`. -/
theorem seam_min (b e : Option α) (l : List α) :
    IsLeast {k | ∃ l', l' ~ l ∧ adj (b.toList ++ l' ++ e.toList) = k} (seamOpt b e l) := by
  refine ⟨?_, by rintro _ ⟨l', h, rfl⟩; exact seam_lower_bound b e l l' h⟩
  obtain ⟨l', h, hle⟩ := seam_exists e _ b l rfl
  exact ⟨l', h, le_antisymm hle (seam_lower_bound b e l l' h)⟩

/-- Without seams this is the main theorem again. -/
theorem seamOpt_none_none (l : List α) : seamOpt none none l = 2 * M l - l.length - 1 :=
  (seam_min none none l).unique (by simpa using min_adj_isLeast l)

end MinAdj
