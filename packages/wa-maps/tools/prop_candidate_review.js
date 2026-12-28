(() => {
  "use strict";

  const STORAGE_KEY = "dystopia-prop-candidate-decisions-v1";
  const decisionLabels = {
    pending: "Pending",
    approved: "Approved",
    rejected: "Rejected",
    "needs-split": "Needs split",
    "needs-combine": "Needs combine",
  };
  const collisionLabels = {
    pending: "Collision pending",
    correct: "Collision correct",
    "needs-adjustment": "Collision adjust",
    none: "No collision",
  };
  const metadataLabels = {
    pending: "Naming pending",
    accepted: "Naming accepted",
  };
  const promotionLabels = {
    pending: "Not promoted",
    promoted: "Promoted",
  };
  const semanticNamePattern = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
  const semanticPlaceholderPattern = /(?:^|_)(?:R\d+C\d+|S\d+)(?:_|$)/;
  const stableIdPattern = /^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$/;
  const semanticFields = [
    "semanticName",
    "prefabClass",
    "semanticRoles",
    "zoneTags",
    "terrainTags",
    "placementAnchors",
  ];
  const cards = [...document.querySelectorAll(".candidate[data-candidate-id]")];
  const sourceCards = [...document.querySelectorAll(".source-card[data-source-key]")];
  const saveStatus = document.querySelector("[data-save-status]");
  const detectionFilter = document.querySelector("[data-detection-filter]");
  const decisionFilter = document.querySelector("[data-decision-filter]");
  const collisionFilter = document.querySelector("[data-collision-filter]");
  const metadataFilter = document.querySelector("[data-metadata-filter]");
  const promotionFilter = document.querySelector("[data-promotion-filter]");
  const searchFilter = document.querySelector("[data-search-filter]");
  const reviewGroups = [...document.querySelectorAll("[data-review-group]")];
  const reviewGroupCards = new Map(
    [...document.querySelectorAll("[data-review-group-cards]")].map((container) => [
      container.dataset.reviewGroupCards,
      container,
    ]),
  );
  const delayedSaves = new WeakMap();
  let decisions = {};
  let staleDecisionCount = 0;
  let supersededDecisionCount = 0;
  let serverAvailable = location.protocol === "http:" || location.protocol === "https:";
  let saveQueue = Promise.resolve();
  let saveVersion = 0;

  function setSaveStatus(label, state = "") {
    if (!saveStatus) return;
    saveStatus.textContent = label;
    saveStatus.dataset.state = state;
  }

  function savedStatusLabel() {
    const details = [];
    if (supersededDecisionCount) details.push(`${supersededDecisionCount} superseded`);
    if (staleDecisionCount) details.push(`${staleDecisionCount} stale`);
    return details.length ? `Saved / ${details.join(" / ")}` : "Saved";
  }

  function normalizeTags(value) {
    return [
      ...new Set(
        value
          .split(",")
          .map((tag) => tag.trim().toLowerCase().replace(/\s+/g, "-"))
          .filter(Boolean),
      ),
    ].sort();
  }

  function field(card, name) {
    return card.querySelector(`[data-field="${name}"]`);
  }

  function proposalFromCard(card) {
    try {
      const proposal = JSON.parse(card.dataset.metadataProposal || "{}");
      return {
        semanticName: proposal.semanticName || "",
        prefabClass: proposal.prefabClass || "",
        semanticRoles: proposal.semanticRoles || [],
        zoneTags: proposal.zoneTags || [],
        terrainTags: proposal.terrainTags || [],
        placementAnchors: proposal.placementAnchors || [],
        confidence: proposal.confidence || "low",
        basis: proposal.basis || [],
        evidence: proposal.evidence || [],
        origin: proposal.origin || "heuristic",
      };
    } catch {
      return {
        semanticName: "",
        prefabClass: "",
        semanticRoles: [],
        zoneTags: [],
        terrainTags: [],
        placementAnchors: [],
        confidence: "low",
        basis: [],
        evidence: [],
        origin: "heuristic",
      };
    }
  }

  function fallbackFromCard(card) {
    try {
      return JSON.parse(card.dataset.metadataFallback || "{}");
    } catch {
      return {};
    }
  }

  function reviewSeedFromCard(card) {
    try {
      return card.dataset.reviewSeed ? JSON.parse(card.dataset.reviewSeed) : undefined;
    } catch {
      return undefined;
    }
  }

  function recordFromCard(card) {
    return {
      source: card.dataset.sourceKey,
      decision: card.dataset.decision || "pending",
      collisionDecision: card.dataset.collisionDecision || "pending",
      metadataDecision: card.dataset.metadataDecision || "pending",
      semanticNameOrigin: card.dataset.semanticNameOrigin || "generated",
      promotionDecision: card.dataset.promotionDecision || "pending",
      semanticName: field(card, "semanticName")?.value.trim() || "",
      prefabClass: field(card, "prefabClass")?.value || "",
      semanticRoles: normalizeTags(field(card, "semanticRoles")?.value || ""),
      zoneTags: normalizeTags(field(card, "zoneTags")?.value || ""),
      terrainTags: normalizeTags(field(card, "terrainTags")?.value || ""),
      placementAnchors: [...card.querySelectorAll("[data-placement-anchor]:checked")]
        .map((input) => input.value)
        .sort(),
      collisionNote: field(card, "collisionNote")?.value.trim() || "",
      note: field(card, "note")?.value.trim() || "",
    };
  }

  function isEmptyPending(record) {
    return (
      record.decision === "pending" &&
      record.collisionDecision === "pending" &&
      record.metadataDecision === "pending" &&
      record.promotionDecision === "pending" &&
      !record.semanticName &&
      !record.prefabClass &&
      record.semanticRoles.length === 0 &&
      record.zoneTags.length === 0 &&
      record.terrainTags.length === 0 &&
      record.placementAnchors.length === 0 &&
      !record.collisionNote &&
      !record.note
    );
  }

  function metadataComplete(record) {
    const semanticRoles = record.semanticRoles || [];
    const zoneTags = record.zoneTags || [];
    const terrainTags = record.terrainTags || [];
    const placementAnchors = record.placementAnchors || [];
    return Boolean(
      semanticNamePattern.test(record.semanticName || "") &&
      !semanticPlaceholderPattern.test(record.semanticName || "") &&
      record.prefabClass &&
      semanticRoles.length > 0 &&
      semanticRoles.every((tag) => stableIdPattern.test(tag)) &&
      zoneTags.length > 0 &&
      zoneTags.every((tag) => stableIdPattern.test(tag)) &&
      terrainTags.every((tag) => stableIdPattern.test(tag)) &&
      placementAnchors.length > 0,
    );
  }

  function sameValues(left, right) {
    return JSON.stringify(left || []) === JSON.stringify(right || []);
  }

  function metadataMatchesProposal(record, proposal) {
    return (
      record.semanticName === proposal.semanticName &&
      record.prefabClass === proposal.prefabClass &&
      sameValues(record.semanticRoles, proposal.semanticRoles) &&
      sameValues(record.zoneTags, proposal.zoneTags) &&
      sameValues(record.terrainTags, proposal.terrainTags) &&
      sameValues(record.placementAnchors, proposal.placementAnchors)
    );
  }

  function applyMetadata(card, record) {
    field(card, "semanticName").value = record.semanticName || "";
    field(card, "prefabClass").value = record.prefabClass || "";
    field(card, "semanticRoles").value = (record.semanticRoles || []).join(", ");
    field(card, "zoneTags").value = (record.zoneTags || []).join(", ");
    field(card, "terrainTags").value = (record.terrainTags || []).join(", ");
    const anchors = new Set(record.placementAnchors || []);
    for (const input of card.querySelectorAll("[data-placement-anchor]")) {
      input.checked = anchors.has(input.value);
    }
  }

  function applyRecord(card, record = {}) {
    const proposal = proposalFromCard(card);
    const effective = { ...proposal, ...record };
    if ((record.metadataDecision || "pending") === "pending") {
      const fallback = fallbackFromCard(card);
      for (const name of semanticFields) {
        const saved = record[name];
        const previousProposal = fallback[name];
        const inherited = Array.isArray(saved)
          ? sameValues(saved, previousProposal)
          : saved === previousProposal;
        if (!(name in record) || inherited) effective[name] = proposal[name];
      }
    }
    card.dataset.decision = record.decision || "pending";
    card.dataset.collisionDecision = record.collisionDecision || "pending";
    card.dataset.metadataDecision = record.metadataDecision || "pending";
    const legacyOwnerName =
      !("semanticNameOrigin" in record) &&
      proposal.origin.includes("catalog") &&
      record.semanticName === proposal.semanticName;
    card.dataset.semanticNameOrigin =
      record.semanticNameOrigin || (legacyOwnerName ? "owner" : "generated");
    card.dataset.promotionDecision = record.promotionDecision || "pending";
    applyMetadata(card, effective);
    field(card, "collisionNote").value = record.collisionNote || "";
    field(card, "note").value = record.note || "";
    updateCard(card);
  }

  function updateCard(card) {
    const record = recordFromCard(card);
    const label = card.querySelector("[data-decision-label]");
    const collisionLabel = card.querySelector("[data-collision-label]");
    const metadataLabel = card.querySelector("[data-metadata-label]");
    const promotionLabel = card.querySelector("[data-promotion-label]");
    const proposalLabel = card.querySelector("[data-proposal-label]");
    const readiness = card.querySelector("[data-readiness-label]");
    const semanticNameSummary = card.querySelector("[data-semantic-name-summary]");
    const semanticStateSummary = card.querySelector("[data-semantic-state-summary]");
    const classificationAction = card.querySelector("[data-classification-summary-action]");
    if (label) label.textContent = decisionLabels[record.decision];
    if (collisionLabel) collisionLabel.textContent = collisionLabels[record.collisionDecision];
    if (metadataLabel) metadataLabel.textContent = metadataLabels[record.metadataDecision];
    if (promotionLabel) promotionLabel.textContent = promotionLabels[record.promotionDecision];
    if (proposalLabel) {
      const proposal = proposalFromCard(card);
      const matches = metadataMatchesProposal(record, proposal);
      const origin =
        {
          manifest: "Manifest",
          batch: "Batch",
          "batch+classifier": "Classifier",
          classifier: "Classifier",
          catalog: "Catalog",
          "batch+catalog": "Catalog + batch",
          "batch+classifier+catalog": "Catalog + classifier",
          "classifier+catalog": "Catalog + classifier",
        }[proposal.origin] || "Auto";
      const classifierAbstained = proposal.evidence.includes("classifier-abstained");
      proposalLabel.textContent = classifierAbstained
        ? "Classifier abstained"
        : matches
          ? `${origin} ${proposal.confidence}`
          : proposal.origin.includes("classifier")
            ? "Classifier proposal"
            : "Adjusted";
      proposalLabel.dataset.adjusted = String(!matches);
    }
    for (const button of card.querySelectorAll("[data-decision]")) {
      button.setAttribute("aria-pressed", String(button.dataset.decision === record.decision));
    }
    for (const button of card.querySelectorAll("[data-collision-decision]")) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.collisionDecision === record.collisionDecision),
      );
    }
    for (const button of card.querySelectorAll("[data-metadata-decision]")) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.metadataDecision === record.metadataDecision),
      );
    }
    for (const button of card.querySelectorAll("[data-promotion-decision]")) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.promotionDecision === record.promotionDecision),
      );
    }
    const complete = metadataComplete(record);
    const collisionResolved = ["correct", "none"].includes(record.collisionDecision);
    const duplicateName = card.dataset.nameDuplicate === "true";
    const proposal = proposalFromCard(card);
    const classifierAbstained = proposal.evidence.includes("classifier-abstained");
    const classifierReviewRequired =
      proposal.origin.includes("classifier") &&
      card.dataset.semanticNameOrigin !== "owner" &&
      (classifierAbstained || record.semanticName !== proposal.semanticName);
    card.dataset.classifierReviewRequired = String(classifierReviewRequired);
    const cropReady = record.decision === "approved" && collisionResolved;
    const semanticsAccepted = complete && record.metadataDecision === "accepted";
    const promotionEligible = cropReady && semanticsAccepted && !duplicateName;
    const promoted = record.promotionDecision === "promoted";
    const promotionReady = promotionEligible && !promoted;
    card.dataset.metadata = complete ? "complete" : "incomplete";
    card.dataset.cropReady = String(cropReady);
    card.dataset.semanticsAccepted = String(semanticsAccepted);
    card.dataset.promotionEligible = String(promotionEligible);
    card.dataset.promotionReady = String(promotionReady);
    const acceptButton = card.querySelector('[data-metadata-decision="accepted"]');
    if (acceptButton) {
      acceptButton.disabled = record.decision !== "approved" || !complete || duplicateName;
    }
    const promoteButton = card.querySelector('[data-promotion-decision="promoted"]');
    const removeButton = card.querySelector('[data-promotion-decision="pending"]');
    if (promoteButton) promoteButton.disabled = !promotionEligible || promoted;
    if (removeButton) removeButton.disabled = !promoted;
    if (semanticNameSummary) {
      semanticNameSummary.textContent = record.semanticName || "No name proposed";
    }
    if (semanticStateSummary) {
      if (classifierAbstained && card.dataset.semanticNameOrigin !== "owner")
        semanticStateSummary.textContent = "Classifier abstained; manual name needed";
      else if (classifierReviewRequired)
        semanticStateSummary.textContent = "Classifier proposal available";
      else if (record.metadataDecision === "accepted")
        semanticStateSummary.textContent = "Accepted";
      else if (duplicateName) semanticStateSummary.textContent = "Duplicate name; edit required";
      else if (complete) semanticStateSummary.textContent = "Ready for owner acceptance";
      else semanticStateSummary.textContent = "Edit required before acceptance";
    }
    if (classificationAction) {
      classificationAction.textContent = classifierReviewRequired
        ? "Review classifier"
        : record.metadataDecision === "accepted"
          ? "Accepted"
          : complete
            ? "Review and accept"
            : "Edit";
    }
    const classification = card.querySelector("[data-classification]");
    if (
      classification &&
      cropReady &&
      (record.metadataDecision !== "accepted" || classifierReviewRequired) &&
      card.dataset.classificationInitialized !== "true"
    ) {
      classification.open = true;
    }
    card.dataset.classificationInitialized = "true";
    if (readiness) {
      if (promoted) readiness.textContent = "Runtime active";
      else if (record.decision !== "approved") readiness.textContent = "";
      else if (!collisionResolved) readiness.textContent = "Needs collision";
      else if (semanticPlaceholderPattern.test(record.semanticName || ""))
        readiness.textContent = "Needs descriptive name";
      else if (!complete) readiness.textContent = "Needs metadata";
      else if (classifierReviewRequired) readiness.textContent = "Needs classifier review";
      else if (record.metadataDecision !== "accepted")
        readiness.textContent = "Needs naming review";
      else if (duplicateName) readiness.textContent = "Duplicate name";
      else readiness.textContent = "Ready to promote";
    }
    moveCardToReviewGroup(card);
  }

  function refreshNameUniqueness() {
    const activeRecords = new Map(Object.entries(decisions));
    for (const card of cards) activeRecords.set(card.dataset.candidateId, recordFromCard(card));
    const counts = new Map();
    for (const record of activeRecords.values()) {
      const name = (record.semanticName || "").trim().toUpperCase();
      if (record.decision === "approved" && name) {
        counts.set(name, (counts.get(name) || 0) + 1);
      }
    }
    for (const card of cards) {
      const name = (field(card, "semanticName")?.value || "").trim().toUpperCase();
      card.dataset.nameDuplicate = String(Boolean(name) && (counts.get(name) || 0) > 1);
      updateCard(card);
    }
  }

  function reviewGroupForCard(card) {
    if (card.dataset.decision === "rejected") return "rejected";
    if (card.dataset.cropReady !== "true") return "manual";
    if (card.dataset.classifierReviewRequired === "true") return "naming";
    if (card.dataset.promotionDecision === "promoted") return "promoted";
    if (card.dataset.promotionReady === "true") return "promotion";
    return "naming";
  }

  function moveCardToReviewGroup(card) {
    const group = reviewGroupForCard(card);
    const container = reviewGroupCards.get(group);
    if (container && card.parentElement !== container) container.append(card);
    card.dataset.reviewBucket = group;
  }

  function updateReviewGroups(filtersActive = false) {
    for (const group of reviewGroups) {
      const groupCards = [...group.querySelectorAll(":scope > .candidate-grid > .candidate")];
      const visible = groupCards.filter((card) => !card.hidden).length;
      const count = group.querySelector("[data-review-group-count]");
      if (count) {
        count.textContent = filtersActive
          ? `${visible} shown / ${groupCards.length}`
          : groupCards.length;
      }
      group.hidden = filtersActive && visible === 0;
      if (filtersActive && visible > 0 && !group.open) {
        group.open = true;
        group.dataset.filterOpened = "true";
      } else if (!filtersActive && group.dataset.filterOpened === "true") {
        group.open = group.dataset.defaultOpen === "true";
        delete group.dataset.filterOpened;
      }
    }
  }

  function storeLocally(version) {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ schemaVersion: "prop-candidate-decisions@1", decisions }),
      );
      if (version === saveVersion) setSaveStatus("Browser saved", "saved");
      return true;
    } catch {
      if (version === saveVersion) setSaveStatus("Unsaved", "error");
      return false;
    }
  }

  function saveCard(card) {
    const candidateId = card.dataset.candidateId;
    const payload = { candidateId, ...recordFromCard(card) };
    if (isEmptyPending(payload)) delete decisions[candidateId];
    else decisions[candidateId] = payload;
    refreshNameUniqueness();
    updateProgress();
    updateFilters();
    setSaveStatus("Saving", "saving");
    const version = ++saveVersion;

    saveQueue = saveQueue
      .catch(() => undefined)
      .then(async () => {
        if (!serverAvailable) {
          storeLocally(version);
          return;
        }
        try {
          const response = await fetch("/api/decisions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          if (!response.ok) {
            const failure = await response.json().catch(() => ({}));
            if (version === saveVersion) {
              try {
                const reload = await fetch("/api/decisions", { cache: "no-store" });
                if (reload.ok) applyDecisionState(await reload.json());
              } catch (error) {
                console.error(error);
              }
              setSaveStatus(failure.error || `Save failed (${response.status})`, "error");
            }
            return;
          }
          const state = await response.json();
          decisions = state.decisions || {};
          staleDecisionCount = state.staleDecisionCount || 0;
          supersededDecisionCount = state.supersededDecisionCount || 0;
          if (version === saveVersion) {
            setSaveStatus(savedStatusLabel(), "saved");
          }
          updateProgress();
        } catch (error) {
          serverAvailable = false;
          storeLocally(version);
          console.error(error);
        }
      });
  }

  function scheduleSave(card) {
    clearTimeout(delayedSaves.get(card));
    delayedSaves.set(
      card,
      setTimeout(() => saveCard(card), 450),
    );
  }

  function updateFilters() {
    const detection = detectionFilter?.value || "all";
    const decision = decisionFilter?.value || "all";
    const collision = collisionFilter?.value || "all";
    const metadata = metadataFilter?.value || "all";
    const promotion = promotionFilter?.value || "all";
    const search = searchFilter?.value.trim().toLowerCase() || "";
    const filtersActive =
      detection !== "all" ||
      decision !== "all" ||
      collision !== "all" ||
      metadata !== "all" ||
      promotion !== "all" ||
      Boolean(search);
    for (const card of cards) {
      const record = recordFromCard(card);
      const haystack = [
        card.dataset.candidateId,
        record.semanticName,
        record.prefabClass,
        record.semanticRoles.join(" "),
        record.zoneTags.join(" "),
        record.terrainTags.join(" "),
        record.placementAnchors.join(" "),
        record.collisionDecision,
        record.metadataDecision,
        record.promotionDecision,
        card.dataset.metadataOrigin,
        card.dataset.semanticNameOrigin,
        card.dataset.classifierReviewRequired,
        proposalFromCard(card).evidence.join(" "),
        record.collisionNote,
        record.note,
      ]
        .join(" ")
        .toLowerCase();
      card.hidden = !(
        (detection === "all" || card.dataset.detectionStatus === detection) &&
        (decision === "all" || record.decision === decision) &&
        (collision === "all" || record.collisionDecision === collision) &&
        (metadata === "all" ||
          (metadata === "pending" && record.metadataDecision === "pending") ||
          (metadata === "accepted" && record.metadataDecision === "accepted") ||
          (metadata === "classifier" && card.dataset.classifierReviewRequired === "true") ||
          (metadata === "catalog" && card.dataset.metadataOrigin === "catalog") ||
          (metadata === "manifest" && card.dataset.metadataOrigin === "manifest") ||
          (metadata === "heuristic" && card.dataset.metadataOrigin === "heuristic") ||
          (metadata === "duplicate" && card.dataset.nameDuplicate === "true")) &&
        (promotion === "all" ||
          (promotion === "pending" && record.promotionDecision === "pending") ||
          (promotion === "ready" && card.dataset.promotionReady === "true") ||
          (promotion === "promoted" && record.promotionDecision === "promoted")) &&
        (!search || haystack.includes(search))
      );
    }
    updateReviewGroups(filtersActive);
  }

  function updateProgress() {
    if (cards.length > 0) {
      const records = cards.map(recordFromCard);
      const reviewed = records.filter((record) => record.decision !== "pending").length;
      const approved = records.filter((record) => record.decision === "approved").length;
      const cropReady = cards.filter((card) => card.dataset.cropReady === "true").length;
      const metadataAccepted = records.filter(
        (record) => record.metadataDecision === "accepted",
      ).length;
      const promotionReady = cards.filter((card) => card.dataset.promotionReady === "true").length;
      const promoted = records.filter((record) => record.promotionDecision === "promoted").length;
      const progress = document.querySelector("[data-review-progress]");
      const cropReadiness = document.querySelector("[data-crop-ready-progress]");
      const metadataProgress = document.querySelector("[data-metadata-progress]");
      const readiness = document.querySelector("[data-ready-progress]");
      if (progress) progress.textContent = `${reviewed} / ${cards.length} reviewed`;
      if (cropReadiness) {
        cropReadiness.textContent = `${cropReady} / ${approved} geometry ready`;
      }
      if (metadataProgress) {
        metadataProgress.textContent = `${metadataAccepted} / ${cropReady} names accepted`;
      }
      if (readiness) {
        readiness.textContent = `${promotionReady} ready / ${promoted} promoted`;
      }
    }

    for (const sourceCard of sourceCards) {
      const source = sourceCard.dataset.sourceKey;
      const total = Number(sourceCard.dataset.candidateCount || 0);
      const records = Object.values(decisions).filter((record) => record.source === source);
      const reviewed = records.filter((record) => record.decision !== "pending").length;
      const target = sourceCard.querySelector("[data-source-progress]");
      if (target) target.textContent = `${reviewed} / ${total} reviewed`;
    }
    const total = sourceCards.reduce(
      (sum, sourceCard) => sum + Number(sourceCard.dataset.candidateCount || 0),
      0,
    );
    if (sourceCards.length > 0) {
      const reviewed = Object.values(decisions).filter(
        (record) => record.decision !== "pending",
      ).length;
      const progress = document.querySelector("[data-review-progress]");
      if (progress) progress.textContent = `${reviewed} / ${total} reviewed`;
    }
  }

  function applyDecisionState(state) {
    decisions = state.decisions || {};
    staleDecisionCount = state.staleDecisionCount || 0;
    supersededDecisionCount = state.supersededDecisionCount || 0;
    for (const card of cards) {
      applyRecord(card, decisions[card.dataset.candidateId] || reviewSeedFromCard(card));
    }
    refreshNameUniqueness();
    updateProgress();
    updateFilters();
  }

  async function loadState() {
    setSaveStatus("Loading", "saving");
    if (serverAvailable) {
      try {
        const response = await fetch("/api/decisions", { cache: "no-store" });
        if (!response.ok) throw new Error(`load failed (${response.status})`);
        const state = await response.json();
        decisions = state.decisions || {};
        staleDecisionCount = state.staleDecisionCount || 0;
        supersededDecisionCount = state.supersededDecisionCount || 0;
        setSaveStatus(savedStatusLabel(), "saved");
      } catch (error) {
        serverAvailable = false;
        console.error(error);
      }
    }
    if (!serverAvailable) {
      try {
        const state = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
        decisions = state.decisions || {};
        setSaveStatus("Browser saved", "saved");
      } catch {
        decisions = {};
        setSaveStatus("Unsaved", "error");
      }
    }
    applyDecisionState({ decisions, staleDecisionCount, supersededDecisionCount });
  }

  for (const card of cards) {
    for (const button of card.querySelectorAll("[data-decision]")) {
      button.addEventListener("click", () => {
        card.dataset.decision = button.dataset.decision;
        card.dataset.promotionDecision = "pending";
        if (button.dataset.decision !== "approved") {
          card.dataset.metadataDecision = "pending";
        }
        if (button.dataset.decision === "approved") {
          const details = card.querySelector("[data-classification]");
          if (details) details.open = true;
        }
        saveCard(card);
      });
    }
    for (const button of card.querySelectorAll("[data-metadata-decision]")) {
      button.addEventListener("click", () => {
        card.dataset.metadataDecision = button.dataset.metadataDecision;
        if (button.dataset.metadataDecision === "accepted") {
          card.dataset.semanticNameOrigin = "owner";
        }
        card.dataset.promotionDecision = "pending";
        saveCard(card);
      });
    }
    for (const button of card.querySelectorAll("[data-promotion-decision]")) {
      button.addEventListener("click", () => {
        card.dataset.promotionDecision = button.dataset.promotionDecision;
        saveCard(card);
      });
    }
    for (const button of card.querySelectorAll("[data-collision-decision]")) {
      button.addEventListener("click", () => {
        card.dataset.collisionDecision = button.dataset.collisionDecision;
        card.dataset.promotionDecision = "pending";
        if (button.dataset.collisionDecision === "needs-adjustment") {
          const details = card.querySelector("[data-classification]");
          if (details) details.open = true;
        }
        saveCard(card);
      });
    }
    for (const input of card.querySelectorAll("input[type='text']")) {
      input.addEventListener("input", () => {
        if (input.dataset.field === "semanticName") {
          card.dataset.semanticNameOrigin = "owner";
        }
        card.dataset.metadataDecision = "pending";
        card.dataset.promotionDecision = "pending";
        updateCard(card);
        scheduleSave(card);
      });
    }
    for (const input of card.querySelectorAll("textarea")) {
      input.addEventListener("input", () => {
        updateCard(card);
        scheduleSave(card);
      });
    }
    for (const input of card.querySelectorAll("select, input[type='checkbox']")) {
      input.addEventListener("change", () => {
        card.dataset.metadataDecision = "pending";
        card.dataset.promotionDecision = "pending";
        saveCard(card);
      });
    }
    card.querySelector("[data-reset-metadata]")?.addEventListener("click", () => {
      applyMetadata(card, proposalFromCard(card));
      card.dataset.semanticNameOrigin = "generated";
      card.dataset.metadataDecision = "pending";
      card.dataset.promotionDecision = "pending";
      saveCard(card);
    });
    card.querySelector("[data-apply-proposed-name]")?.addEventListener("click", () => {
      field(card, "semanticName").value = proposalFromCard(card).semanticName || "";
      card.dataset.semanticNameOrigin = "generated";
      card.dataset.metadataDecision = "pending";
      card.dataset.promotionDecision = "pending";
      saveCard(card);
    });
  }
  detectionFilter?.addEventListener("change", updateFilters);
  decisionFilter?.addEventListener("change", updateFilters);
  collisionFilter?.addEventListener("change", updateFilters);
  metadataFilter?.addEventListener("change", updateFilters);
  promotionFilter?.addEventListener("change", updateFilters);
  searchFilter?.addEventListener("input", updateFilters);

  document.querySelector("[data-export-decisions]")?.addEventListener("click", () => {
    const blob = new Blob(
      [JSON.stringify({ schemaVersion: "prop-candidate-decisions@1", decisions }, null, 2) + "\n"],
      { type: "application/json" },
    );
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "prop-candidate-decisions.json";
    link.click();
    URL.revokeObjectURL(link.href);
  });

  loadState();
})();
