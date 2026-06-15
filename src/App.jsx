import { useEffect, useMemo, useRef, useState } from "react";

const PALETTE = [
  {
    type: "transformer",
    label: "变压器",
    hint: "容量/电压比",
    attach: "branch",
    defaults: {
      name: "变压器 T",
      code: "T",
      capacity: 630,
      ratio: "10/0.4kV",
      loadRate: 68,
      status: "运行",
    },
  },
  {
    type: "voltageSource",
    label: "电压源",
    hint: "单端电源",
    attach: "branch",
    defaults: {
      name: "电压源 VS",
      code: "VS",
      voltage: "10kV",
      sourceType: "电网等值",
      status: "运行",
    },
  },
  {
    type: "line",
    label: "线路",
    hint: "电压/长度/型号",
    attach: "line",
    defaults: {
      name: "10kV 馈线",
      voltage: "10kV",
      length: 120,
      model: "JKLGYJ-70",
      erection: "架空",
      remark: "",
    },
  },
  {
    type: "tower",
    label: "杆塔",
    hint: "实心节点",
    attach: "inline",
    defaults: {
      name: "杆塔",
      code: "#",
      material: "水泥杆",
      height: 12,
      status: "运行",
    },
  },
  {
    type: "pv",
    label: "分布式光伏",
    hint: "发电容量",
    attach: "branch",
    defaults: {
      name: "分布式光伏 PV",
      code: "PV",
      capacity: 200,
      inverter: 200,
      method: "三相四线",
      powerFactor: 1,
      status: "规划中",
    },
  },
  {
    type: "tieSwitch",
    label: "联络开关",
    hint: "常开/常闭",
    attach: "inline",
    defaults: {
      name: "联络开关 QS",
      code: "QS",
      state: "常开",
      remote: "支持遥控",
      status: "运行",
    },
  },
  {
    type: "breaker",
    label: "断路器",
    hint: "保护/开断",
    attach: "inline",
    defaults: {
      name: "断路器 CB",
      code: "CB",
      current: 630,
      breaking: 20,
      status: "运行",
    },
  },
];

const LINE_MODELS = ["JKLGYJ-70", "JKLGYJ-95", "JKLGYJ-120", "YJV22-3x240", "LGJ-150"];
const VOLTAGES = ["0.4kV", "10kV", "20kV", "35kV"];
const CANVAS = { width: 1080, height: 650 };
const RIGHT_ANGLE_TARGETS = [90, 180, 270, 360];
const ROTATION_SNAP_THRESHOLD = 5;
const MIN_ZOOM = 50;
const MAX_ZOOM = 250;
const ZOOM_STEP = 25;
const VIEW_PADDING = 900;
const EDGE_PAN_ZONE = 72;
const EDGE_PAN_MAX_SPEED = 4;
const MAX_VIEW_SIZE = viewSizeForZoom(MIN_ZOOM);
const UNDO_LIMIT = 80;
const BACKGROUND_PADDING_X = Math.ceil(Math.max(VIEW_PADDING, MAX_VIEW_SIZE.width - CANVAS.width + VIEW_PADDING));
const BACKGROUND_PADDING_Y = Math.ceil(Math.max(VIEW_PADDING, MAX_VIEW_SIZE.height - CANVAS.height + VIEW_PADDING));
const BACKGROUND_BOUNDS = {
  x: -BACKGROUND_PADDING_X,
  y: -BACKGROUND_PADDING_Y,
  width: CANVAS.width + BACKGROUND_PADDING_X * 2,
  height: CANVAS.height + BACKGROUND_PADDING_Y * 2,
};
const LAYER_OPTIONS = [
  { id: "devices", label: "设备图层" },
  { id: "lines", label: "线路图层" },
  { id: "labels", label: "标注图层" },
];
const DEVICE_TERMINAL_OFFSETS = {
  transformer: [
    { id: "left", label: "低压侧端点", x: -60, y: 0 },
    { id: "right", label: "高压侧端点", x: 56, y: 0 },
  ],
  voltageSource: [{ id: "out", label: "电源端点", x: 52, y: 0 }],
  pv: [{ id: "left", label: "并网端点", x: -52, y: 0 }],
  tieSwitch: [
    { id: "left", label: "左端点", x: -34, y: 0 },
    { id: "right", label: "右端点", x: 38, y: 0 },
  ],
  breaker: [
    { id: "left", label: "进线端点", x: -52, y: 0 },
    { id: "right", label: "出线端点", x: 52, y: 0 },
  ],
  tower: [{ id: "node", label: "杆塔节点", x: 0, y: 0 }],
};
const PREFERRED_DEVICE_TERMINALS = {
  transformer: "left",
  voltageSource: "out",
  pv: "left",
  tieSwitch: "left",
  breaker: "left",
  tower: "node",
};

const initialElements = [];

function cloneElements(elements) {
  return elements.map((item) => ({ ...item, attach: item.attach ? { ...item.attach } : undefined }));
}

function snapshotMatches(left, right) {
  if (!left || !right) return false;
  return (
    left.selectedId === right.selectedId &&
    left.projectName === right.projectName &&
    left.currentProjectId === right.currentProjectId &&
    JSON.stringify(left.elements) === JSON.stringify(right.elements)
  );
}

function paletteFor(type) {
  return PALETTE.find((item) => item.type === type);
}

function pointToSegmentDistance(point, start, end) {
  const vx = end.x - start.x;
  const vy = end.y - start.y;
  const wx = point.x - start.x;
  const wy = point.y - start.y;
  const lengthSquared = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lengthSquared));
  const projection = { x: start.x + t * vx, y: start.y + t * vy };
  const dx = point.x - projection.x;
  const dy = point.y - projection.y;
  return { distance: Math.hypot(dx, dy), point: projection };
}

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function viewSizeForZoom(zoom) {
  const scale = zoom / 100;
  return {
    width: CANVAS.width / scale,
    height: CANVAS.height / scale,
  };
}

function clampPanForZoom(pan, zoom) {
  const viewSize = viewSizeForZoom(zoom);
  const clampAxis = (value, viewLength, canvasLength) => {
    if (viewLength >= canvasLength) {
      return clampNumber(value, canvasLength - viewLength - VIEW_PADDING, VIEW_PADDING);
    }
    return clampNumber(value, -VIEW_PADDING, canvasLength - viewLength + VIEW_PADDING);
  };
  return {
    x: clampAxis(pan.x, viewSize.width, CANVAS.width),
    y: clampAxis(pan.y, viewSize.height, CANVAS.height),
  };
}

function viewBoxForZoom(zoom, pan) {
  const viewSize = viewSizeForZoom(zoom);
  const clampedPan = clampPanForZoom(pan, zoom);
  return {
    x: clampedPan.x,
    y: clampedPan.y,
    width: viewSize.width,
    height: viewSize.height,
  };
}

function makeId(type, elements) {
  const next = elements.filter((item) => item.type === type).length + 1;
  return `${type}-${Date.now()}-${next}`;
}

function towerNumberFrom(item) {
  if (item?.type !== "tower") return 0;
  const text = `${item.code ?? ""} ${item.name ?? ""}`;
  const match = text.match(/#\s*(\d+)/);
  return match ? Number(match[1]) : 0;
}

function nextTowerNumber(elements) {
  const maxNumber = elements.reduce((max, item) => Math.max(max, towerNumberFrom(item)), 0);
  return maxNumber + 1;
}

function towerCode(number) {
  return `#${String(number).padStart(2, "0")}`;
}

function makeName(type, elements) {
  const count = elements.filter((item) => item.type === type).length + 1;
  const defaults = paletteFor(type)?.defaults ?? {};
  if (type === "tower") return `杆塔 ${towerCode(nextTowerNumber(elements))}`;
  if (type === "pv") return `分布式光伏 PV${count}`;
  if (type === "tieSwitch") return `联络开关 QS${count}`;
  if (type === "breaker") return `断路器 CB${count}`;
  if (type === "transformer") return `变压器 T${count}`;
  if (type === "voltageSource") return `电压源 VS${count}`;
  if (type === "line") return `10kV 馈线 F${String(count).padStart(2, "0")}`;
  return `${defaults.name ?? "设备"} ${count}`;
}

function makeCode(type, elements) {
  const count = elements.filter((item) => item.type === type).length + 1;
  if (type === "tower") return towerCode(nextTowerNumber(elements));
  if (type === "pv") return `PV${count}`;
  if (type === "tieSwitch") return `QS${count}`;
  if (type === "breaker") return `CB${count}`;
  if (type === "transformer") return `T${count}`;
  if (type === "voltageSource") return `VS${count}`;
  return `L${String(count).padStart(2, "0")}`;
}

function applySnapForType(type, point, snap, fallbackRotation = 0) {
  if (!snap) return { x: point.x, y: point.y, attach: undefined };
  const rotation = autoRotationForSnap(type, snap, fallbackRotation);
  if (snap.kind === "terminal") {
    const deviceTerminal = chooseDeviceTerminalForSnap(type, point, snap, rotation);
    const nextPoint = pointForDeviceTerminalAt(type, snap.point, rotation, deviceTerminal?.id);
    return {
      x: nextPoint.x,
      y: nextPoint.y,
      rotation,
      attach: {
        targetId: snap.owner.id,
        endpointId: snap.terminal.id,
        deviceEndpointId: deviceTerminal?.id,
        x: snap.point.x,
        y: snap.point.y,
        mode: "terminal",
        label: `${snap.owner.name} ${snap.terminal.label}`,
      },
    };
  }
  if (snap.kind === "lineEndpoint") {
    const deviceTerminal = snap.terminal ?? chooseDeviceTerminalForSnap(type, point, snap, rotation);
    const nextPoint = snap.devicePoint ?? pointForDeviceTerminalAt(type, snap.point, rotation, deviceTerminal?.id);
    return {
      x: nextPoint.x,
      y: nextPoint.y,
      rotation,
      attach: {
        lineId: snap.targetLine.id,
        endpointId: snap.targetEndpoint.id,
        deviceEndpointId: deviceTerminal?.id,
        x: snap.point.x,
        y: snap.point.y,
        mode: "lineEndpoint",
        label: `${snap.targetLine.name} ${snap.targetEndpoint.label}`,
      },
    };
  }
  if (snap.kind !== "line") return { x: point.x, y: point.y, attach: undefined };
  const config = paletteFor(type);
  if (config?.attach === "inline") {
    return {
      x: snap.point.x,
      y: snap.point.y,
      rotation,
      attach: { lineId: snap.line.id, x: snap.point.x, y: snap.point.y, mode: "inline" },
    };
  }
  if (config?.attach === "branch") {
    return {
      x: point.x,
      y: point.y,
      rotation,
      attach: { lineId: snap.line.id, x: snap.point.x, y: snap.point.y, mode: "branch" },
    };
  }
  return { x: point.x, y: point.y, attach: undefined };
}

function normalizeAngle(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  const normalized = ((number % 360) + 360) % 360;
  return Math.round(normalized * 10) / 10;
}

function snapAngle(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  const normalized = normalizeAngle(number);
  for (const target of RIGHT_ANGLE_TARGETS) {
    if (target === 360) {
      if (number >= 355 || normalized >= 355) return 360;
      continue;
    }
    if (Math.abs(normalized - target) <= ROTATION_SNAP_THRESHOLD) return target;
  }
  return normalized;
}

function lineAngle(line) {
  if (!line || line.type !== "line") return 0;
  if (Number.isFinite(line.rotation)) return line.rotation;
  return normalizeAngle((Math.atan2(line.y2 - line.y1, line.x2 - line.x1) * 180) / Math.PI);
}

function lineDirectionAngle(line) {
  if (!line || line.type !== "line") return 0;
  return Math.abs(line.y2 - line.y1) > Math.abs(line.x2 - line.x1) ? 90 : 0;
}

function lineFromSnap(snap) {
  if (snap?.kind === "line") return snap.line;
  if (snap?.kind === "lineEndpoint") return snap.targetLine;
  if (snap?.kind === "terminal") return snap.targetLine;
  return null;
}

function autoRotationForSnap(type, snap, fallback = 0) {
  if (type !== "transformer") return fallback;
  const line = lineFromSnap(snap);
  return line ? lineDirectionAngle(line) : fallback;
}

function rotateLineToAngle(line, angle) {
  const center = { x: (line.x1 + line.x2) / 2, y: (line.y1 + line.y2) / 2 };
  const length = Math.max(1, Math.hypot(line.x2 - line.x1, line.y2 - line.y1));
  const radians = ((angle === 360 ? 0 : angle) * Math.PI) / 180;
  const dx = Math.cos(radians) * (length / 2);
  const dy = Math.sin(radians) * (length / 2);
  return {
    x1: center.x - dx,
    y1: center.y - dy,
    x2: center.x + dx,
    y2: center.y + dy,
    rotation: angle,
  };
}

function pointRatioOnLine(point, line) {
  const vx = line.x2 - line.x1;
  const vy = line.y2 - line.y1;
  const lengthSquared = vx * vx + vy * vy || 1;
  return Math.max(0, Math.min(1, ((point.x - line.x1) * vx + (point.y - line.y1) * vy) / lengthSquared));
}

function pointAtRatio(line, ratio) {
  return {
    x: line.x1 + (line.x2 - line.x1) * ratio,
    y: line.y1 + (line.y2 - line.y1) * ratio,
  };
}

function orthogonalEnd(start, point) {
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return { x: point.x, y: start.y };
  }
  return { x: start.x, y: point.y };
}

function createOrthogonalLine(start, rawEnd, elements) {
  const end = orthogonalEnd(start, rawEnd);
  const length = Math.max(1, Math.round(Math.hypot(end.x - start.x, end.y - start.y)));
  const rotation = normalizeAngle((Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI);

  return {
    ...createElement("line", end, elements),
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
    length,
    rotation,
  };
}

function pointClose(left, right, tolerance = 2) {
  return Math.hypot(left.x - right.x, left.y - right.y) <= tolerance;
}

function findTowerAtPoint(elements, point) {
  return elements.find((item) => item.type === "tower" && pointClose(item, point));
}

function lineEndpointAtPoint(lines, point) {
  for (const line of lines) {
    const endpoint = lineEndpointPoints(line).find((item) => pointClose(item, point));
    if (endpoint) return { line, endpoint };
  }
  return null;
}

function createTowerForLineEndpoint(line, endpoint, elements) {
  const tower = createElement("tower", endpoint, elements);
  return {
    ...tower,
    autoCreated: "lineEndpointTower",
    x: endpoint.x,
    y: endpoint.y,
    attach: {
      lineId: line.id,
      endpointId: endpoint.id,
      x: endpoint.x,
      y: endpoint.y,
      mode: "lineEndpoint",
      label: `${line.name} ${endpoint.label}`,
    },
  };
}

function createLineWithEndpointTowers(line, elements) {
  const additions = [line];
  let numberedElements = [...elements, line];

  for (const endpoint of lineEndpointPoints(line)) {
    if (findTowerAtPoint(numberedElements, endpoint)) continue;
    const tower = createTowerForLineEndpoint(line, endpoint, numberedElements);
    additions.push(tower);
    numberedElements = [...numberedElements, tower];
  }

  return additions;
}

function lineHitPolygon(line, padding = 18) {
  const dx = line.x2 - line.x1;
  const dy = line.y2 - line.y1;
  const length = Math.hypot(dx, dy) || 1;
  const nx = (-dy / length) * padding;
  const ny = (dx / length) * padding;
  return [
    `${line.x1 + nx},${line.y1 + ny}`,
    `${line.x2 + nx},${line.y2 + ny}`,
    `${line.x2 - nx},${line.y2 - ny}`,
    `${line.x1 - nx},${line.y1 - ny}`,
  ].join(" ");
}

function pointInExpandedRect(point, rect, padding) {
  return (
    point.x >= rect.x - padding &&
    point.x <= rect.x + rect.width + padding &&
    point.y >= rect.y - padding &&
    point.y <= rect.y + rect.height + padding
  );
}

function pointInExpandedCircle(point, circle, padding) {
  return Math.hypot(point.x - circle.x, point.y - circle.y) <= circle.r + padding;
}

function deviceHitBounds(item) {
  if (!item || item.type === "line") return null;
  const bounds = {
    transformer: { x: item.x - 72, y: item.y - 50, width: 144, height: 142 },
    voltageSource: { x: item.x - 62, y: item.y - 44, width: 132, height: 112 },
    pv: { x: item.x - 72, y: item.y - 48, width: 144, height: 132 },
    tieSwitch: { x: item.x - 48, y: item.y - 36, width: 102, height: 86 },
    breaker: { x: item.x - 66, y: item.y - 42, width: 132, height: 104 },
  };
  if (item.type === "tower") return { kind: "circle", x: item.x, y: item.y, r: 24 };
  return bounds[item.type] ? { kind: "rect", ...bounds[item.type] } : null;
}

function hitTestElement(point, elements, padding) {
  const devices = elements.filter((item) => item.type !== "line").slice().reverse();
  for (const item of devices) {
    const bounds = deviceHitBounds(item);
    if (!bounds) continue;
    if (bounds.kind === "circle" && pointInExpandedCircle(point, bounds, padding)) return item;
    if (bounds.kind === "rect" && pointInExpandedRect(point, bounds, padding)) return item;
  }

  const lines = elements.filter((item) => item.type === "line").slice().reverse();
  for (const line of lines) {
    const distance = pointToSegmentDistance(point, { x: line.x1, y: line.y1 }, { x: line.x2, y: line.y2 }).distance;
    if (distance <= Math.max(18, padding)) return line;
  }

  return null;
}

function lineEndpointPoints(line) {
  if (!line || line.type !== "line") return [];
  return [
    { id: "start", label: "线路起点", x: line.x1, y: line.y1, ownerId: line.id, ownerName: line.name },
    { id: "end", label: "线路终点", x: line.x2, y: line.y2, ownerId: line.id, ownerName: line.name },
  ];
}

function isEndpointSnap(snap) {
  return snap?.kind === "terminal" || snap?.kind === "lineEndpoint";
}

function lineLabelText(line) {
  return `${line.voltage} ${line.model} ${line.length}m`;
}

function boxOf(item) {
  if (!item) return { x: 0, y: 0, width: 0, height: 0 };
  if ("boxX" in item) return { x: item.boxX, y: item.boxY, width: item.width, height: item.height };
  return { x: item.x, y: item.y, width: item.width, height: item.height };
}

function boxesOverlap(left, right, gap = 8) {
  return !(
    left.x + left.width + gap < right.x ||
    right.x + right.width + gap < left.x ||
    left.y + left.height + gap < right.y ||
    right.y + right.height + gap < left.y
  );
}

function collisionScore(label, obstacles, gap = 8) {
  const labelBox = boxOf(label);
  return obstacles.reduce((score, obstacle) => {
    const obstacleBox = boxOf(obstacle);
    if (!boxesOverlap(labelBox, obstacleBox, gap)) return score;
    const overlapX = Math.max(
      0,
      Math.min(labelBox.x + labelBox.width + gap, obstacleBox.x + obstacleBox.width + gap) -
        Math.max(labelBox.x - gap, obstacleBox.x - gap),
    );
    const overlapY = Math.max(
      0,
      Math.min(labelBox.y + labelBox.height + gap, obstacleBox.y + obstacleBox.height + gap) -
        Math.max(labelBox.y - gap, obstacleBox.y - gap),
    );
    return score + overlapX * overlapY;
  }, 0);
}

function hasCollision(label, obstacles, gap = 8) {
  const labelBox = boxOf(label);
  return obstacles.some((obstacle) => boxesOverlap(labelBox, boxOf(obstacle), gap));
}

function clampLabelBox(label) {
  const margin = 12;
  const boxX = Math.max(margin, Math.min(CANVAS.width - label.width - margin, label.x - label.width / 2));
  const boxY = Math.max(margin, Math.min(CANVAS.height - label.height - margin, label.y - label.height / 2));
  return {
    ...label,
    boxX,
    boxY,
    textX: boxX + label.width / 2,
    textY: boxY + label.height / 2 + 4,
  };
}

function createLineLabelCandidates(line, index, selectedId, hoveredId) {
  const text = lineLabelText(line);
  const mid = { x: (line.x1 + line.x2) / 2, y: (line.y1 + line.y2) / 2 };
  const dx = line.x2 - line.x1;
  const dy = line.y2 - line.y1;
  const geometryLength = Math.hypot(dx, dy);
  const isVertical = Math.abs(dy) > Math.abs(dx);
  const selected = line.id === selectedId;
  const hovered = line.id === hoveredId;
  const forced = selected || hovered;
  const width = Math.min(176, Math.max(96, text.length * 7 + 18));
  const height = 24;
  const primarySide = mid.x > CANVAS.width - 170 ? -1 : 1;
  const primaryY = mid.y < 42 ? 28 : -24;
  const positions = isVertical
    ? [
        { x: mid.x + primarySide * 72, y: mid.y },
        { x: mid.x - primarySide * 72, y: mid.y },
        { x: mid.x + primarySide * 106, y: mid.y - 28 },
        { x: mid.x - primarySide * 106, y: mid.y + 28 },
      ]
    : [
        { x: mid.x, y: mid.y + primaryY },
        { x: mid.x, y: mid.y - primaryY },
        { x: mid.x - 74, y: mid.y + primaryY },
        { x: mid.x + 74, y: mid.y + primaryY },
        { x: mid.x - 74, y: mid.y - primaryY },
        { x: mid.x + 74, y: mid.y - primaryY },
      ];
  const autoShow = geometryLength >= 115;
  const basePriority = (selected ? 1000 : 0) + (hovered ? 800 : 0) + Math.round(geometryLength);

  return positions.map((position, positionIndex) =>
    clampLabelBox({
      id: line.id,
      index,
      text,
      selected,
      hovered,
      forced,
      autoShow,
      priority: basePriority - positionIndex * 16,
      width,
      height,
      x: position.x,
      y: position.y,
      positionIndex,
    }),
  );
}

function buildLineLabels(lines, selectedId, hoveredId, obstacles = []) {
  const candidateGroups = lines
    .map((line, index) => createLineLabelCandidates(line, index, selectedId, hoveredId))
    .filter((group) => group[0]?.forced || group[0]?.autoShow)
    .sort((left, right) => right[0].priority - left[0].priority);
  const placed = [];

  for (const group of candidateGroups) {
    const placedObstacles = [...obstacles, ...placed];
    const cleanLabel = group.find((label) => !hasCollision(label, placedObstacles));
    if (cleanLabel) {
      placed.push(cleanLabel);
      continue;
    }

    if (group[0].forced) {
      placed.push(
        [...group].sort(
          (left, right) =>
            collisionScore(left, placedObstacles) - collisionScore(right, placedObstacles) ||
            left.positionIndex - right.positionIndex,
        )[0],
      );
    }
  }

  return placed.sort((left, right) => left.index - right.index);
}

function createTowerLabelCandidates(tower) {
  const text = tower.code || tower.name || "";
  const width = Math.max(34, text.length * 10 + 16);
  const height = 22;
  const positions = [
    { placement: "top", x: tower.x, y: tower.y - 22 },
    { placement: "bottom", x: tower.x, y: tower.y + 26 },
    { placement: "left", x: tower.x - 42, y: tower.y - 2 },
    { placement: "right", x: tower.x + 42, y: tower.y - 2 },
    { placement: "top-left", x: tower.x - 38, y: tower.y - 24 },
    { placement: "top-right", x: tower.x + 38, y: tower.y - 24 },
    { placement: "bottom-left", x: tower.x - 38, y: tower.y + 28 },
    { placement: "bottom-right", x: tower.x + 38, y: tower.y + 28 },
  ];

  return positions.map((position, positionIndex) => {
    const boxX = position.x - width / 2;
    const boxY = position.y - height / 2;
    return {
      id: tower.id,
      text,
      width,
      height,
      x: position.x,
      y: position.y,
      boxX,
      boxY,
      textX: boxX + width / 2,
      textY: boxY + height / 2 + 4,
      placement: position.placement,
      positionIndex,
    };
  });
}

function preferredTowerLabelObstacles(devices) {
  return devices.filter((item) => item.type === "tower").map((tower) => createTowerLabelCandidates(tower)[0]);
}

function buildTowerLabels(devices, lineLabels) {
  const towers = devices.filter((item) => item.type === "tower");
  const placed = [];

  for (const tower of towers) {
    const candidates = createTowerLabelCandidates(tower);
    const obstacles = [...lineLabels, ...placed];
    const cleanLabel = candidates.find((label) => !hasCollision(label, obstacles, 6));
    const label =
      cleanLabel ??
      [...candidates].sort(
        (left, right) =>
          collisionScore(left, obstacles, 6) - collisionScore(right, obstacles, 6) ||
          left.positionIndex - right.positionIndex,
      )[0];
    placed.push(label);
  }

  return placed;
}

function rotateOffset(offsetX, offsetY, angle) {
  const radians = ((angle === 360 ? 0 : angle) * Math.PI) / 180;
  return {
    x: offsetX * Math.cos(radians) - offsetY * Math.sin(radians),
    y: offsetX * Math.sin(radians) + offsetY * Math.cos(radians),
  };
}

function terminalPoints(item) {
  if (!item || item.type === "line") return [];
  const angle = item.rotation ?? 0;

  return (DEVICE_TERMINAL_OFFSETS[item.type] ?? []).map((terminal) => {
    const rotated = rotateOffset(terminal.x, terminal.y, angle);
    return {
      ...terminal,
      x: item.x + rotated.x,
      y: item.y + rotated.y,
      ownerId: item.id,
      ownerName: item.name,
    };
  });
}

function terminalOffset(type, terminalId, rotation = 0) {
  const terminals = DEVICE_TERMINAL_OFFSETS[type] ?? [];
  const preferredId = PREFERRED_DEVICE_TERMINALS[type];
  const terminal = terminals.find((item) => item.id === terminalId) ?? terminals.find((item) => item.id === preferredId) ?? terminals[0];
  return terminal ? { ...terminal, ...rotateOffset(terminal.x, terminal.y, rotation) } : null;
}

function pointForDeviceTerminalAt(type, targetPoint, rotation = 0, terminalId) {
  const terminal = terminalOffset(type, terminalId, rotation);
  if (!terminal) return { x: targetPoint.x, y: targetPoint.y };
  return {
    x: targetPoint.x - terminal.x,
    y: targetPoint.y - terminal.y,
  };
}

function closestDeviceTerminal(type, centerPoint, targetPoint, rotation = 0) {
  const terminals = terminalPoints({ type, x: centerPoint.x, y: centerPoint.y, rotation });
  return (
    terminals
      .map((terminal) => ({
        terminal,
        distance: Math.hypot(terminal.x - targetPoint.x, terminal.y - targetPoint.y),
      }))
      .sort((left, right) => left.distance - right.distance)[0]?.terminal ?? null
  );
}

function endpointOutwardVector(line, endpoint) {
  if (!line || !endpoint) return null;
  const other =
    endpoint.id === "start" ? { x: line.x2, y: line.y2 } : { x: line.x1, y: line.y1 };
  const dx = endpoint.x - other.x;
  const dy = endpoint.y - other.y;
  const length = Math.hypot(dx, dy) || 1;
  return { x: dx / length, y: dy / length };
}

function deviceTerminalForLineEndpoint(type, line, endpoint, rotation = 0) {
  const outward = endpointOutwardVector(line, endpoint);
  if (!outward) return null;
  const terminals = DEVICE_TERMINAL_OFFSETS[type] ?? [];
  return (
    terminals
      .map((terminal) => {
        const offset = rotateOffset(terminal.x, terminal.y, rotation);
        return {
          ...terminal,
          ...offset,
          score: offset.x * outward.x + offset.y * outward.y,
        };
      })
      .sort((left, right) => left.score - right.score)[0] ?? null
  );
}

function chooseDeviceTerminalForSnap(type, centerPoint, snap, rotation = 0) {
  if (snap?.deviceTerminal) return snap.deviceTerminal;
  if (snap?.terminal && snap.kind === "lineEndpoint") return snap.terminal;
  const targetPoint = snap?.point;
  if (!targetPoint) return null;
  const centerDistance = Math.hypot(centerPoint.x - targetPoint.x, centerPoint.y - targetPoint.y);
  if (centerDistance <= 8 && snap.targetLine && snap.targetEndpoint) {
    return deviceTerminalForLineEndpoint(type, snap.targetLine, snap.targetEndpoint, rotation);
  }
  return closestDeviceTerminal(type, centerPoint, targetPoint, rotation);
}

function branchPathForItem(item) {
  if (item?.type === "voltageSource" || item?.type === "pv") {
    const terminal = terminalPoints(item)[0];
    if (terminal) return `M${item.attach.x} ${item.attach.y}H${terminal.x}V${terminal.y}`;
  }
  return `M${item.attach.x} ${item.attach.y}V${item.y - 58}H${item.x - 18}`;
}

function DeviceTerminalDots({ item }) {
  const terminals = terminalPoints(item);
  if (terminals.length === 0) return null;

  return (
    <g className="device-terminal-dots">
      {terminals.map((terminal) => (
        <circle key={`${item.id}-${terminal.id}-dot`} cx={terminal.x} cy={terminal.y} r="5" />
      ))}
    </g>
  );
}

function createElement(type, point, elements, snap) {
  if (type === "line") {
    const id = makeId(type, elements);
    return {
      id,
      type,
      name: makeName(type, elements),
      voltage: "10kV",
      length: 80,
      model: "JKLGYJ-70",
      erection: "架空",
      remark: "",
      rotation: 0,
      x1: Math.max(36, point.x - 95),
      y1: point.y,
      x2: Math.min(CANVAS.width - 36, point.x + 95),
      y2: point.y,
    };
  }

  const defaults = paletteFor(type)?.defaults ?? {};
  const snapped = applySnapForType(type, point, snap);
  return {
    id: makeId(type, elements),
    type,
    ...defaults,
    name: makeName(type, elements),
    code: makeCode(type, elements),
    x: snapped.x,
    y: snapped.y,
    rotation: snapped.rotation ?? autoRotationForSnap(type, snap, 0),
    attach: snapped.attach,
  };
}

function SymbolPreview({ type }) {
  if (type === "transformer") {
    return (
      <svg viewBox="0 0 48 40" aria-hidden="true">
        <circle cx="20" cy="20" r="8" />
        <circle cx="28" cy="20" r="8" />
        <path d="M5 20h7M36 20h7" />
      </svg>
    );
  }
  if (type === "line") {
    return (
      <svg viewBox="0 0 48 40" aria-hidden="true">
        <path d="M5 21h38" />
        <path d="M10 13c8 3 18 3 28 0" />
        <path d="M10 27c8-3 18-3 28 0" />
      </svg>
    );
  }
  if (type === "voltageSource") {
    return (
      <svg viewBox="0 0 48 40" aria-hidden="true">
        <circle cx="19" cy="20" r="12" />
        <path d="M31 20h10" />
        <path d="M12 20c3-8 8 8 14 0" />
        <path d="M19 9v5M16.5 11.5h5" />
        <path d="M16 30h6" />
      </svg>
    );
  }
  if (type === "tower") {
    return (
      <svg viewBox="0 0 48 40" aria-hidden="true">
        <circle cx="24" cy="20" r="6" className="filled" />
        <path d="M12 20h24" className="muted-line" />
      </svg>
    );
  }
  if (type === "pv") {
    return (
      <svg viewBox="0 0 48 40" aria-hidden="true">
        <path d="M5 20h7" />
        <rect x="12" y="8" width="28" height="24" rx="1" />
        <path d="M21.33 8v24M30.66 8v24M12 16h28M12 24h28" />
      </svg>
    );
  }
  if (type === "tieSwitch") {
    return (
      <svg viewBox="0 0 48 40" aria-hidden="true">
        <path d="M8 22h12l14-10" />
        <path d="M34 22h6" />
        <circle cx="20" cy="22" r="2.6" />
        <circle cx="34" cy="22" r="2.6" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 48 40" aria-hidden="true">
      <path d="M9 20h9M30 20h9" />
      <rect x="18" y="10" width="12" height="20" />
      <path d="M18 10l12 20M30 10L18 30" />
    </svg>
  );
}

function HitRect({ x, y, width, height, rx = 8 }) {
  return <rect className="hit-area" x={x} y={y} width={width} height={height} rx={rx} />;
}

function HitCircle({ cx, cy, r }) {
  return <circle className="hit-area" cx={cx} cy={cy} r={r} />;
}

function DeviceGlyph({ item, selected, ghost, labelPlacement, showLabels = true }) {
  const colorClass = selected ? "is-selected" : "";
  const rotation = item.rotation ?? 0;
  const geometryTransform = `rotate(${rotation === 360 ? 0 : rotation} ${item.x} ${item.y})`;

  if (item.type === "transformer") {
    return (
      <g className={`device transformer ${colorClass}`}>
        <HitRect x={item.x - 72} y={item.y - 50} width="144" height="142" />
        <g transform={geometryTransform}>
          <line x1={item.x - 60} y1={item.y} x2={item.x - 30} y2={item.y} />
          <circle cx={item.x - 12} cy={item.y} r="18" />
          <circle cx={item.x + 12} cy={item.y} r="18" />
          <line x1={item.x + 30} y1={item.y} x2={item.x + 56} y2={item.y} />
        </g>
        {showLabels && (
          <>
            <text x={item.x} y={item.y + 55} textAnchor="middle" className="main-label">
              {item.name}
            </text>
            <text x={item.x} y={item.y + 75} textAnchor="middle" className="sub-label">
              S={item.capacity}kVA
            </text>
          </>
        )}
      </g>
    );
  }

  if (item.type === "voltageSource") {
    return (
      <g className={`device voltage-source ${colorClass}`}>
        <HitRect x={item.x - 62} y={item.y - 44} width="132" height="112" />
        <g transform={geometryTransform}>
          <circle cx={item.x - 8} cy={item.y} r="28" />
          <line x1={item.x + 20} y1={item.y} x2={item.x + 52} y2={item.y} />
          <path d={`M${item.x - 24} ${item.y}c5-15 12 15 22 0s17-15 22 0`} />
          <line x1={item.x - 8} y1={item.y - 22} x2={item.x - 8} y2={item.y - 12} />
          <line x1={item.x - 13} y1={item.y - 17} x2={item.x - 3} y2={item.y - 17} />
          <line x1={item.x - 13} y1={item.y + 18} x2={item.x - 3} y2={item.y + 18} />
        </g>
        {showLabels && (
          <>
            <text x={item.x - 4} y={item.y + 52} textAnchor="middle" className="main-label">
              {item.name}
            </text>
            <text x={item.x - 4} y={item.y + 70} textAnchor="middle" className="sub-label">
              U={item.voltage}
            </text>
          </>
        )}
      </g>
    );
  }

  if (item.type === "tower") {
    const label = labelPlacement ?? createTowerLabelCandidates(item)[0];
    return (
      <g className={`device tower-dot ${colorClass}`}>
        <HitCircle cx={item.x} cy={item.y} r="24" />
        <g transform={geometryTransform}>
          <circle cx={item.x} cy={item.y} r="7" />
        </g>
        {showLabels && (
          <text x={label.textX} y={label.textY} textAnchor="middle" className="main-label tower-label">
            {item.code}
          </text>
        )}
      </g>
    );
  }

  if (item.type === "pv") {
    return (
      <g className={`device pv ${colorClass}`}>
        <HitRect x={item.x - 72} y={item.y - 48} width="144" height="132" />
        <g transform={geometryTransform}>
          <line x1={item.x - 52} y1={item.y} x2={item.x - 30} y2={item.y} />
          <rect x={item.x - 30} y={item.y - 30} width="60" height="60" rx="2" />
          <line x1={item.x - 10} y1={item.y - 30} x2={item.x - 10} y2={item.y + 30} />
          <line x1={item.x + 10} y1={item.y - 30} x2={item.x + 10} y2={item.y + 30} />
          <line x1={item.x - 30} y1={item.y - 10} x2={item.x + 30} y2={item.y - 10} />
          <line x1={item.x - 30} y1={item.y + 10} x2={item.x + 30} y2={item.y + 10} />
        </g>
        {showLabels && (
          <>
            <text x={item.x} y={item.y + 66} textAnchor="middle" className="main-label active-text">
              {item.name}
            </text>
            <text x={item.x} y={item.y + 85} textAnchor="middle" className="sub-label active-text">
              P={item.capacity}kWp
            </text>
          </>
        )}
      </g>
    );
  }

  if (item.type === "tieSwitch") {
    return (
      <g className={`device switch ${colorClass}`}>
        <HitRect x={item.x - 48} y={item.y - 36} width="102" height="86" />
        <g transform={geometryTransform}>
          <line x1={item.x - 34} y1={item.y} x2={item.x - 8} y2={item.y} />
          <line x1={item.x - 8} y1={item.y} x2={item.x + 22} y2={item.y - 20} />
          <line x1={item.x + 22} y1={item.y} x2={item.x + 38} y2={item.y} />
          <circle cx={item.x - 8} cy={item.y} r="4" />
          <circle cx={item.x + 22} cy={item.y} r="4" />
        </g>
        {showLabels && (
          <text x={item.x + 2} y={item.y + 35} textAnchor="middle" className="main-label">
            {item.name}
          </text>
        )}
      </g>
    );
  }

  if (item.type === "breaker") {
    return (
      <g className={`device breaker ${colorClass}`}>
        <HitRect x={item.x - 66} y={item.y - 42} width="132" height="104" />
        <g transform={geometryTransform}>
          <line x1={item.x - 52} y1={item.y} x2={item.x - 28} y2={item.y} />
          <line x1={item.x + 28} y1={item.y} x2={item.x + 52} y2={item.y} />
          <rect x={item.x - 28} y={item.y - 24} width="56" height="48" />
          <path d={`M${item.x - 28} ${item.y - 24}L${item.x + 28} ${item.y + 24}`} />
          <path d={`M${item.x + 28} ${item.y - 24}L${item.x - 28} ${item.y + 24}`} />
        </g>
        {showLabels && (
          <text x={item.x} y={item.y + 46} textAnchor="middle" className="main-label">
            {item.name}
          </text>
        )}
      </g>
    );
  }

  if (ghost) {
    return (
      <g className="device ghost">
        <circle cx={item.x} cy={item.y} r="10" />
      </g>
    );
  }

  return null;
}

function Field({ label, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function numberInputValue(value) {
  return value === "" ? "" : Number(value);
}

function attachModeText(attach) {
  if (attach?.mode === "terminal") return "已吸附设备端点";
  if (attach?.mode === "lineEndpoint") return "已吸附线路端点";
  return "在线路上（自动挂接）";
}

function Inspector({ selected, updateSelected, rotateSelected, detachSelected }) {
  if (!selected) {
    return (
      <aside className="inspector">
        <div className="panel-title">
          <div>
            <strong>对象属性</strong>
            <span>请选择画布元素</span>
          </div>
          <button type="button">×</button>
        </div>
        <div className="empty-state">
          <strong>还没有选中对象</strong>
          <p>从顶部元件栏拖动设备到画布，靠近线路时会显示绿色自动挂接点。</p>
        </div>
      </aside>
    );
  }

  return (
    <aside className="inspector">
      <div className="panel-title">
        <div>
          <strong>对象属性</strong>
          <span>
            当前选择：
            <b>{selected.name}</b>
          </span>
        </div>
        <button type="button">×</button>
      </div>

      <section className="property-group">
        <header>
          <strong>基本信息</strong>
          <span>⌃</span>
        </header>
        <Field label="名称">
          <input value={selected.name} onChange={(event) => updateSelected({ name: event.target.value })} />
        </Field>
        {"code" in selected && (
          <Field label="编号">
            <input value={selected.code} onChange={(event) => updateSelected({ code: event.target.value })} />
          </Field>
        )}
        <Field label="类型">
          <input value={paletteFor(selected.type)?.label ?? selected.type} readOnly />
        </Field>
        {"status" in selected && (
          <Field label="状态">
            <select value={selected.status} onChange={(event) => updateSelected({ status: event.target.value })}>
              <option>运行</option>
              <option>规划中</option>
              <option>备用</option>
              <option>停运</option>
            </select>
          </Field>
        )}
        <Field label="图形角度">
          <div className="angle-readout">
            {selected.type === "line" ? lineAngle(selected) : (selected.rotation ?? 0)}°
          </div>
        </Field>
        <div className="angle-actions">
          <button type="button" onClick={() => rotateSelected(-90)}>
            逆时针90°
          </button>
          <button type="button" onClick={() => rotateSelected(90)}>
            顺时针90°
          </button>
        </div>
      </section>

      {selected.type === "line" && (
        <section className="property-group">
          <header>
            <strong>线路参数</strong>
            <span>⌃</span>
          </header>
          <Field label="电压等级">
            <select value={selected.voltage} onChange={(event) => updateSelected({ voltage: event.target.value })}>
              {VOLTAGES.map((voltage) => (
                <option key={voltage}>{voltage}</option>
              ))}
            </select>
          </Field>
          <Field label="线路长度">
            <div className="with-unit">
              <input
                type="number"
                value={selected.length}
                min="0"
                onChange={(event) => updateSelected({ length: numberInputValue(event.target.value) })}
              />
              <span>m</span>
            </div>
          </Field>
          <Field label="线路型号">
            <select value={selected.model} onChange={(event) => updateSelected({ model: event.target.value })}>
              {LINE_MODELS.map((model) => (
                <option key={model}>{model}</option>
              ))}
            </select>
          </Field>
          <Field label="敷设方式">
            <select value={selected.erection} onChange={(event) => updateSelected({ erection: event.target.value })}>
              <option>架空</option>
              <option>电缆</option>
              <option>混合</option>
            </select>
          </Field>
          <Field label="备注">
            <input value={selected.remark} onChange={(event) => updateSelected({ remark: event.target.value })} />
          </Field>
        </section>
      )}

      {selected.type === "transformer" && (
        <section className="property-group">
          <header>
            <strong>变压器参数</strong>
            <span>⌃</span>
          </header>
          <Field label="容量">
            <div className="with-unit">
              <input
                type="number"
                min="0"
                value={selected.capacity}
                onChange={(event) => updateSelected({ capacity: numberInputValue(event.target.value) })}
              />
              <span>kVA</span>
            </div>
          </Field>
          <Field label="电压比">
            <input value={selected.ratio} onChange={(event) => updateSelected({ ratio: event.target.value })} />
          </Field>
          <Field label="负载率">
            <div className="with-unit">
              <input
                type="number"
                min="0"
                max="100"
                value={selected.loadRate}
                onChange={(event) => updateSelected({ loadRate: numberInputValue(event.target.value) })}
              />
              <span>%</span>
            </div>
          </Field>
        </section>
      )}

      {selected.type === "voltageSource" && (
        <section className="property-group">
          <header>
            <strong>电压源参数</strong>
            <span>⌃</span>
          </header>
          <Field label="电压等级">
            <select value={selected.voltage} onChange={(event) => updateSelected({ voltage: event.target.value })}>
              {VOLTAGES.map((voltage) => (
                <option key={voltage}>{voltage}</option>
              ))}
            </select>
          </Field>
          <Field label="等值类型">
            <select value={selected.sourceType} onChange={(event) => updateSelected({ sourceType: event.target.value })}>
              <option>电网等值</option>
              <option>发电机等值</option>
              <option>外部电源</option>
            </select>
          </Field>
          <div className="notice">电压源只有右侧一个可连接端点。</div>
        </section>
      )}

      {selected.type === "pv" && (
        <section className="property-group">
          <header>
            <strong>设备参数</strong>
            <span>⌃</span>
          </header>
          <Field label="发电容量">
            <div className="with-unit">
              <input
                type="number"
                min="0"
                value={selected.capacity}
                onChange={(event) => updateSelected({ capacity: numberInputValue(event.target.value) })}
              />
              <span>kWp</span>
            </div>
          </Field>
          <Field label="逆变器容量">
            <div className="with-unit">
              <input
                type="number"
                min="0"
                value={selected.inverter}
                onChange={(event) => updateSelected({ inverter: numberInputValue(event.target.value) })}
              />
              <span>kVA</span>
            </div>
          </Field>
          <Field label="接入方式">
            <select value={selected.method} onChange={(event) => updateSelected({ method: event.target.value })}>
              <option>三相四线</option>
              <option>单相接入</option>
              <option>专变接入</option>
            </select>
          </Field>
          <Field label="功率因数">
            <input
              type="number"
              step="0.01"
              min="0"
              max="1"
              value={selected.powerFactor}
              onChange={(event) => updateSelected({ powerFactor: numberInputValue(event.target.value) })}
            />
          </Field>
        </section>
      )}

      {selected.type === "tower" && (
        <section className="property-group">
          <header>
            <strong>杆塔参数</strong>
            <span>⌃</span>
          </header>
          <div className="notice">杆塔在画布中按要求使用实心小圆点表示。</div>
          <Field label="杆塔材质">
            <select value={selected.material} onChange={(event) => updateSelected({ material: event.target.value })}>
              <option>水泥杆</option>
              <option>钢管杆</option>
              <option>铁塔</option>
            </select>
          </Field>
          <Field label="高度">
            <div className="with-unit">
              <input
                type="number"
                min="0"
                value={selected.height}
                onChange={(event) => updateSelected({ height: numberInputValue(event.target.value) })}
              />
              <span>m</span>
            </div>
          </Field>
        </section>
      )}

      {selected.type === "tieSwitch" && (
        <section className="property-group">
          <header>
            <strong>开关参数</strong>
            <span>⌃</span>
          </header>
          <Field label="开关状态">
            <select value={selected.state} onChange={(event) => updateSelected({ state: event.target.value })}>
              <option>常开</option>
              <option>常闭</option>
              <option>检修</option>
            </select>
          </Field>
          <Field label="遥控能力">
            <select value={selected.remote} onChange={(event) => updateSelected({ remote: event.target.value })}>
              <option>支持遥控</option>
              <option>仅遥信</option>
              <option>无通信</option>
            </select>
          </Field>
        </section>
      )}

      {selected.type === "breaker" && (
        <section className="property-group">
          <header>
            <strong>断路器参数</strong>
            <span>⌃</span>
          </header>
          <Field label="额定电流">
            <div className="with-unit">
              <input
                type="number"
                min="0"
                value={selected.current}
                onChange={(event) => updateSelected({ current: numberInputValue(event.target.value) })}
              />
              <span>A</span>
            </div>
          </Field>
          <Field label="开断能力">
            <div className="with-unit">
              <input
                type="number"
                min="0"
                value={selected.breaking}
                onChange={(event) => updateSelected({ breaking: numberInputValue(event.target.value) })}
              />
              <span>kA</span>
            </div>
          </Field>
        </section>
      )}

      <section className="property-group">
        <header>
          <strong>连接关系</strong>
          <span>⌃</span>
        </header>
        {selected.type === "line" ? (
          <div className="connection-card good">
            <b>主干线路</b>
            <span>可接入杆塔、光伏、开关与保护设备</span>
          </div>
        ) : selected.attach ? (
          <>
            <div className="connection-card good">
              <b>{attachModeText(selected.attach)}</b>
              <span>
                {selected.attach.label ? `${selected.attach.label}，` : ""}
                接入坐标 X {selected.attach.x.toFixed(0)}，Y {selected.attach.y.toFixed(0)}
              </span>
            </div>
            <button type="button" className="secondary-action" onClick={detachSelected}>
              断开连接
            </button>
          </>
        ) : (
          <div className="connection-card warning">
            <b>未挂接</b>
            <span>拖动设备靠近线路即可自动挂接</span>
          </div>
        )}
      </section>
    </aside>
  );
}

export function App() {
  const svgRef = useRef(null);
  const edgePanRef = useRef({ x: 0, y: 0 });
  const lastPointerRef = useRef(null);
  const zoomRef = useRef(100);
  const panRef = useRef({ x: 0, y: 0 });
  const lineDraftRef = useRef(null);
  const dragHistoryRef = useRef(null);
  const historyStateRef = useRef({
    elements: cloneElements(initialElements),
    selectedId: null,
    projectName: "",
    currentProjectId: "",
  });
  const undoStackRef = useRef([]);
  const [elements, setElements] = useState(initialElements);
  const [projectName, setProjectName] = useState("");
  const [currentProjectId, setCurrentProjectId] = useState("");
  const [saveMessage, setSaveMessage] = useState("未保存");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [draftProjectName, setDraftProjectName] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [activeTool, setActiveTool] = useState("select");
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [visibleLayers, setVisibleLayers] = useState({ devices: true, lines: true, labels: true });
  const [elementListHidden, setElementListHidden] = useState(false);
  const [collapsedTreeGroups, setCollapsedTreeGroups] = useState({});
  const [zoom, setZoom] = useState(100);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panDrag, setPanDrag] = useState(null);
  const [skipCanvasClick, setSkipCanvasClick] = useState(false);
  const [cursor, setCursor] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState(null);
  const [snapPreview, setSnapPreview] = useState(null);
  const [lineDraft, setLineDraft] = useState(null);
  const [hoveredId, setHoveredId] = useState(null);

  const selected = useMemo(() => elements.find((item) => item.id === selectedId), [elements, selectedId]);
  const lines = useMemo(() => elements.filter((item) => item.type === "line"), [elements]);
  const devices = useMemo(() => elements.filter((item) => item.type !== "line"), [elements]);
  const interactionLines = visibleLayers.lines ? lines : [];
  const interactionDevices = visibleLayers.devices ? devices : [];
  const deviceTreeGroups = useMemo(
    () =>
      PALETTE.filter((item) => item.type !== "line")
        .map((palette) => ({
          id: `device-${palette.type}`,
          label: palette.label,
          items: devices.filter((item) => item.type === palette.type),
        }))
        .filter((group) => group.items.length > 0),
    [devices],
  );
  const hasTreeItems = lines.length > 0 || devices.length > 0;
  const treeGroupIds = useMemo(
    () => [...(lines.length > 0 ? ["lines"] : []), ...deviceTreeGroups.map((group) => group.id)],
    [deviceTreeGroups, lines.length],
  );
  const allTreeGroupsCollapsed =
    treeGroupIds.length > 0 && treeGroupIds.every((groupId) => collapsedTreeGroups[groupId]);
  const towerLabelObstacles = useMemo(() => preferredTowerLabelObstacles(devices), [devices]);
  const lineLabels = useMemo(
    () => buildLineLabels(lines, selectedId, hoveredId, towerLabelObstacles),
    [lines, selectedId, hoveredId, towerLabelObstacles],
  );
  const towerLabels = useMemo(() => buildTowerLabels(devices, lineLabels), [devices, lineLabels]);
  const towerLabelById = useMemo(
    () => new Map(towerLabels.map((label) => [label.id, label])),
    [towerLabels],
  );
  const totalLength = useMemo(
    () => lines.reduce((sum, line) => sum + Number(line.length || 0), 0),
    [lines],
  );
  const viewBox = useMemo(() => viewBoxForZoom(zoom, pan), [zoom, pan]);

  const currentUndoSnapshot = () => ({
    elements: cloneElements(historyStateRef.current.elements),
    selectedId: historyStateRef.current.selectedId,
    projectName: historyStateRef.current.projectName,
    currentProjectId: historyStateRef.current.currentProjectId,
  });

  const pushUndoSnapshot = () => {
    const snapshot = currentUndoSnapshot();
    const lastSnapshot = undoStackRef.current[undoStackRef.current.length - 1];
    if (snapshotMatches(snapshot, lastSnapshot)) return;
    undoStackRef.current = [...undoStackRef.current.slice(-(UNDO_LIMIT - 1)), snapshot];
  };

  const recordDragUndoSnapshot = (id) => {
    if (dragHistoryRef.current === id) return;
    pushUndoSnapshot();
    dragHistoryRef.current = id;
  };

  const undoLastChange = () => {
    if (lineDraftRef.current) {
      setLineDraft(null);
      setSnapPreview(null);
      setSaveMessage("已取消当前线路绘制");
      stopEdgePan();
      return;
    }

    const previous = undoStackRef.current.pop();
    if (!previous) return;

    stopEdgePan();
    setElements(cloneElements(previous.elements));
    setProjectName(previous.projectName);
    setCurrentProjectId(previous.currentProjectId);
    setSelectedId(previous.selectedId);
    setDrag(null);
    setPanDrag(null);
    dragHistoryRef.current = null;
    setSnapPreview(null);
    setHoveredId(null);
    setSaveMessage("已撤回上一步操作");
  };

  useEffect(() => {
    lineDraftRef.current = lineDraft;
  }, [lineDraft]);

  useEffect(() => {
    historyStateRef.current = {
      elements: cloneElements(elements),
      selectedId,
      projectName,
      currentProjectId,
    };
  }, [elements, selectedId, projectName, currentProjectId]);

  useEffect(() => {
    const handleUndoShortcut = (event) => {
      const isUndo = (event.metaKey || event.ctrlKey) && !event.shiftKey && event.key?.toLowerCase() === "z";
      if (!isUndo) return;
      event.preventDefault();
      undoLastChange();
    };

    window.addEventListener("keydown", handleUndoShortcut);
    return () => window.removeEventListener("keydown", handleUndoShortcut);
  }, []);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  useEffect(() => {
    let frameId;

    const tick = () => {
      const edgePan = edgePanRef.current;
      if ((edgePan.x !== 0 || edgePan.y !== 0) && svgRef.current) {
        const rect = svgRef.current.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
          frameId = window.requestAnimationFrame(tick);
          return;
        }
        const viewSize = viewSizeForZoom(zoomRef.current);
        const dx = (edgePan.x / rect.width) * viewSize.width;
        const dy = (edgePan.y / rect.height) * viewSize.height;
        const current = panRef.current;
        const next = clampPanForZoom({ x: current.x + dx, y: current.y + dy }, zoomRef.current);

        if (next.x !== current.x || next.y !== current.y) {
          panRef.current = next;
          setPan(next);

          const lastPointer = lastPointerRef.current;
          if (lastPointer) {
            setCursor({
              x: next.x + ((lastPointer.x - rect.left) / rect.width) * viewSize.width,
              y: next.y + ((lastPointer.y - rect.top) / rect.height) * viewSize.height,
            });
          }
        }
      }

      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, []);

  useEffect(() => {
    const stopIfOutsideCanvas = (event) => {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      if (!inside) stopEdgePan();
    };

    window.addEventListener("pointermove", stopIfOutsideCanvas);
    window.addEventListener("mousemove", stopIfOutsideCanvas);
    window.addEventListener("pointerup", stopEdgePan);
    window.addEventListener("mouseup", stopEdgePan);
    window.addEventListener("blur", stopEdgePan);
    return () => {
      window.removeEventListener("pointermove", stopIfOutsideCanvas);
      window.removeEventListener("mousemove", stopIfOutsideCanvas);
      window.removeEventListener("pointerup", stopEdgePan);
      window.removeEventListener("mouseup", stopEdgePan);
      window.removeEventListener("blur", stopEdgePan);
    };
  }, []);

  const screenToSvg = (event) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: viewBox.x + ((event.clientX - rect.left) / rect.width) * viewBox.width,
      y: viewBox.y + ((event.clientY - rect.top) / rect.height) * viewBox.height,
    };
  };

  const hitPaddingForEvent = (event, pixels = 18) => {
    const svg = svgRef.current;
    if (!svg) return pixels;
    const rect = svg.getBoundingClientRect();
    const xPadding = (pixels / rect.width) * viewBox.width;
    const yPadding = (pixels / rect.height) * viewBox.height;
    return Math.max(xPadding, yPadding);
  };

  const selectElementNearEvent = (event) => {
    const point = screenToSvg(event);
    const visibleElements = elements.filter((item) => (item.type === "line" ? visibleLayers.lines : visibleLayers.devices));
    const hit = hitTestElement(point, visibleElements, hitPaddingForEvent(event));
    if (!hit) return null;
    setSelectedId(hit.id);
    setSnapPreview(null);
    setLineDraft(null);
    return hit;
  };

  const stopEdgePan = () => {
    edgePanRef.current = { x: 0, y: 0 };
  };

  const updateEdgePanFromEvent = (event, enabled) => {
    lastPointerRef.current = { x: event.clientX, y: event.clientY };
    if (!enabled || !svgRef.current) {
      stopEdgePan();
      return;
    }

    const rect = svgRef.current.getBoundingClientRect();
    const edgeSpeed = (distance) => {
      const ratio = clampNumber((EDGE_PAN_ZONE - distance) / EDGE_PAN_ZONE, 0, 1);
      return ratio * ratio * EDGE_PAN_MAX_SPEED;
    };
    const fromLeft = event.clientX - rect.left;
    const fromRight = rect.right - event.clientX;
    const fromTop = event.clientY - rect.top;
    const fromBottom = rect.bottom - event.clientY;
    let x = 0;
    let y = 0;

    if (fromLeft < EDGE_PAN_ZONE) x = -edgeSpeed(fromLeft);
    else if (fromRight < EDGE_PAN_ZONE) x = edgeSpeed(fromRight);
    if (fromTop < EDGE_PAN_ZONE) y = -edgeSpeed(fromTop);
    else if (fromBottom < EDGE_PAN_ZONE) y = edgeSpeed(fromBottom);

    edgePanRef.current = { x, y };
  };

  const toggleLayerVisibility = (layerId) => {
    const willHide = visibleLayers[layerId];
    if (willHide) {
      if (layerId === "devices" && selected?.type !== "line") setSelectedId(null);
      if (layerId === "lines" && selected?.type === "line") setSelectedId(null);
      setSnapPreview(null);
    }
    setVisibleLayers((current) => ({ ...current, [layerId]: !current[layerId] }));
  };

  const toggleTreeGroup = (groupId) => {
    setCollapsedTreeGroups((current) => ({ ...current, [groupId]: !current[groupId] }));
  };

  const setTreeGroupsCollapsed = (collapsed) => {
    setCollapsedTreeGroups((current) => {
      const next = { ...current };
      treeGroupIds.forEach((groupId) => {
        next[groupId] = collapsed;
      });
      return next;
    });
  };

  const resetView = () => {
    stopEdgePan();
    setZoom(100);
    setPan({ x: 0, y: 0 });
    setPanDrag(null);
    setSkipCanvasClick(false);
  };

  const setZoomAround = (value, event) => {
    stopEdgePan();
    const nextZoom = clampNumber(Math.round(value), MIN_ZOOM, MAX_ZOOM);
    if (!event || !svgRef.current) {
      setZoom(nextZoom);
      setPan((current) => clampPanForZoom(current, nextZoom));
      return;
    }

    const rect = svgRef.current.getBoundingClientRect();
    const anchor = screenToSvg(event);
    const xRatio = (event.clientX - rect.left) / rect.width;
    const yRatio = (event.clientY - rect.top) / rect.height;
    const nextSize = viewSizeForZoom(nextZoom);
    const nextPan = {
      x: anchor.x - xRatio * nextSize.width,
      y: anchor.y - yRatio * nextSize.height,
    };
    setZoom(nextZoom);
    setPan(clampPanForZoom(nextPan, nextZoom));
  };

  const zoomBy = (delta) => {
    setZoomAround(zoom + delta);
  };

  const nearestLineEndpointAtPoint = (point, excludeId) => {
    if (!snapEnabled) return null;
    let nearest = null;
    for (const line of interactionLines) {
      if (line.id === excludeId) continue;
      for (const endpoint of lineEndpointPoints(line)) {
        const distance = Math.hypot(point.x - endpoint.x, point.y - endpoint.y);
        if (distance <= 34 && (!nearest || distance < nearest.distance)) {
          nearest = {
            kind: "lineEndpoint",
            distance,
            point: { x: endpoint.x, y: endpoint.y },
            targetLine: line,
            targetEndpoint: endpoint,
            label: `${line.name} ${endpoint.label}`,
          };
        }
      }
    }
    return nearest;
  };

  const nearestDeviceLineEndpointSnap = (item, point) => {
    if (!snapEnabled || !item || item.type === "line") return null;
    let nearest = null;

    for (const line of interactionLines) {
      const rotation = autoRotationForSnap(item.type, { kind: "lineEndpoint", targetLine: line }, item.rotation ?? 0);
      for (const endpoint of lineEndpointPoints(line)) {
        const snapContext = {
          kind: "lineEndpoint",
          point: { x: endpoint.x, y: endpoint.y },
          targetLine: line,
          targetEndpoint: endpoint,
        };
        const terminal = chooseDeviceTerminalForSnap(item.type, point, snapContext, rotation);
        const offset = terminalOffset(item.type, terminal?.id, rotation);
        if (!terminal || !offset) continue;
        const terminalPoint = { x: point.x + offset.x, y: point.y + offset.y };
        const distance = Math.hypot(terminalPoint.x - endpoint.x, terminalPoint.y - endpoint.y);
        if (distance > 36 || (nearest && distance >= nearest.distance)) continue;
        const adjust = { x: endpoint.x - terminalPoint.x, y: endpoint.y - terminalPoint.y };
        nearest = {
          kind: "lineEndpoint",
          distance,
          point: { x: endpoint.x, y: endpoint.y },
          targetLine: line,
          targetEndpoint: endpoint,
          terminal,
          adjust,
          devicePoint: { x: point.x + adjust.x, y: point.y + adjust.y },
          label: `${line.name} ${endpoint.label}`,
        };
      }
    }

    return nearest;
  };

  const nearestSnap = (point, excludeId) => {
    if (!snapEnabled) return null;
    let nearest = null;

    for (const device of interactionDevices) {
      if (device.id === excludeId) continue;
      for (const terminal of terminalPoints(device)) {
        const distance = Math.hypot(point.x - terminal.x, point.y - terminal.y);
        if (distance <= 34 && (!nearest || distance < nearest.distance || nearest.kind !== "terminal")) {
          const endpointMatch = lineEndpointAtPoint(interactionLines, terminal);
          nearest = {
            kind: "terminal",
            distance,
            point: { x: terminal.x, y: terminal.y },
            terminal,
            owner: device,
            targetLine: endpointMatch?.line,
            targetEndpoint: endpointMatch?.endpoint,
          };
        }
      }
    }

    if (nearest?.kind === "terminal") return nearest;

    const endpointSnap = nearestLineEndpointAtPoint(point, excludeId);
    if (endpointSnap) return endpointSnap;

    for (const line of interactionLines) {
      if (line.id === excludeId) continue;
      const result = pointToSegmentDistance(
        point,
        { x: line.x1, y: line.y1 },
        { x: line.x2, y: line.y2 },
      );
      if (result.distance <= 54 && (!nearest || result.distance < nearest.distance)) {
        nearest = { ...result, kind: "line", line };
      }
    }
    return nearest;
  };

  const nearestLineEndpointSnap = (line) => {
    if (!snapEnabled) return null;
    const endpoints = lineEndpointPoints(line);
    let nearest = null;

    for (const endpoint of endpoints) {
      for (const otherLine of interactionLines) {
        if (otherLine.id === line.id) continue;
        for (const otherEndpoint of lineEndpointPoints(otherLine)) {
          const distance = Math.hypot(endpoint.x - otherEndpoint.x, endpoint.y - otherEndpoint.y);
          if (distance <= 34 && (!nearest || distance < nearest.distance)) {
            nearest = {
              kind: "lineEndpoint",
              distance,
              point: { x: otherEndpoint.x, y: otherEndpoint.y },
              targetLine: otherLine,
              targetEndpoint: otherEndpoint,
              lineEndpoint: endpoint.id,
              adjust: { x: otherEndpoint.x - endpoint.x, y: otherEndpoint.y - endpoint.y },
              label: `${otherLine.name} ${otherEndpoint.label}`,
            };
          }
        }
      }

      for (const device of interactionDevices) {
        if (device.attach?.lineId === line.id) continue;
        for (const terminal of terminalPoints(device)) {
          const distance = Math.hypot(endpoint.x - terminal.x, endpoint.y - terminal.y);
          if (distance <= 34 && (!nearest || distance < nearest.distance)) {
            nearest = {
              kind: "terminal",
              distance,
              point: { x: terminal.x, y: terminal.y },
              terminal,
              owner: device,
              lineEndpoint: endpoint.id,
              adjust: { x: terminal.x - endpoint.x, y: terminal.y - endpoint.y },
            };
          }
        }
      }
    }

    return nearest;
  };

  const updateElement = (id, patch, options = {}) => {
    if (options.history !== false) pushUndoSnapshot();
    setElements((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const updateSelected = (patch) => {
    if (!selected) return;
    updateElement(selected.id, patch);
  };

  const detachSelected = () => {
    if (!selected) return;
    updateElement(selected.id, { attach: undefined });
  };

  const setSelectedAngle = (value) => {
    if (!selected) return;
    const angle = snapAngle(value);

    if (selected.type === "line") {
      const rotatedLine = { ...selected, ...rotateLineToAngle(selected, angle) };
      pushUndoSnapshot();
      setElements((current) =>
        current.map((item) => {
          if (item.id === selected.id) return rotatedLine;
          if (item.attach?.lineId !== selected.id) return item;

          const ratio = pointRatioOnLine(item.attach, selected);
          const attachPoint = pointAtRatio(rotatedLine, ratio);
          const attach = { ...item.attach, x: attachPoint.x, y: attachPoint.y };

          if (item.attach.mode === "inline") {
            return { ...item, x: attachPoint.x, y: attachPoint.y, attach };
          }
          return { ...item, attach };
        }),
      );
      return;
    }

    updateElement(selected.id, { rotation: angle });
  };

  const rotateSelected = (delta) => {
    if (!selected) return;
    const current = selected.type === "line" ? lineAngle(selected) : (selected.rotation ?? 0);
    setSelectedAngle(current + delta);
  };

  const deleteSelected = () => {
    if (!selected) return;
    stopEdgePan();
    pushUndoSnapshot();
    const deletedLineId = selected.type === "line" ? selected.id : null;
    setElements((current) =>
      current.flatMap((item) => {
        if (item.id === selected.id) return [];
        if (deletedLineId && item.attach?.lineId === deletedLineId) {
          if (item.type === "tower" && item.attach.mode === "lineEndpoint") {
            const remainingLines = current.filter((candidate) => candidate.type === "line" && candidate.id !== deletedLineId);
            const reusedEndpoint = lineEndpointAtPoint(remainingLines, item);
            if (!reusedEndpoint) return [];
            return [
              {
                ...item,
                attach: {
                  lineId: reusedEndpoint.line.id,
                  endpointId: reusedEndpoint.endpoint.id,
                  x: reusedEndpoint.endpoint.x,
                  y: reusedEndpoint.endpoint.y,
                  mode: "lineEndpoint",
                  label: `${reusedEndpoint.line.name} ${reusedEndpoint.endpoint.label}`,
                },
              },
            ];
          }
          return [{ ...item, attach: undefined }];
        }
        return [item];
      }),
    );
    setSelectedId(null);
    setSnapPreview(null);
    setLineDraft(null);
    setHoveredId(null);
  };

  const clearAll = () => {
    stopEdgePan();
    if (elements.length > 0) pushUndoSnapshot();
    setElements([]);
    setSelectedId(null);
    setActiveTool("select");
    setLineDraft(null);
    setSnapPreview(null);
    setHoveredId(null);
    resetView();
  };

  const createProject = () => {
    stopEdgePan();
    setDraftProjectName("");
    setExportMenuOpen(false);
    setProjectDialogOpen(true);
  };

  const confirmCreateProject = () => {
    const nextName = draftProjectName.trim();
    if (!nextName) return;
    stopEdgePan();
    if (projectName || currentProjectId || elements.length > 0) pushUndoSnapshot();
    setProjectName(nextName);
    setCurrentProjectId(`project-${Date.now()}`);
    setElements([]);
    setSelectedId(null);
    setActiveTool("select");
    setLineDraft(null);
    setSnapPreview(null);
    setHoveredId(null);
    resetView();
    setSaveMessage("新项目未保存");
    setProjectDialogOpen(false);
  };

  const selectTool = (type) => {
    stopEdgePan();
    setActiveTool(type);
    setLineDraft(null);
  };

  const commitLine = (line) => {
    const additions = createLineWithEndpointTowers(line, elements);
    pushUndoSnapshot();
    setElements((current) => [...current, ...additions]);
    setSelectedId(line.id);
    setLineDraft(null);
    setSnapPreview(null);
    stopEdgePan();
  };

  const addAtPoint = (type, point) => {
    const snap =
      type === "line"
        ? nearestSnap(point)
        : nearestDeviceLineEndpointSnap({ type, x: point.x, y: point.y, rotation: 0 }, point) ?? nearestSnap(point);
    const item = createElement(type, point, elements, snap);
    if (type === "line") {
      commitLine(item);
      return;
    }
    pushUndoSnapshot();
    setElements((current) => [...current, item]);
    setSelectedId(item.id);
    setSnapPreview(null);
  };

  const handleCanvasClick = (event) => {
    if (drag) return;
    if (skipCanvasClick) {
      setSkipCanvasClick(false);
      return;
    }
    const point = screenToSvg(event);

    if (activeTool === "select" || activeTool === "move") {
      if (selectElementNearEvent(event)) return;
      setSelectedId(null);
      return;
    }

    if (activeTool === "line") {
      const clickSnap =
        nearestLineEndpointAtPoint(point) ?? (isEndpointSnap(snapPreview) ? snapPreview : nearestSnap(point));
      const targetPoint = isEndpointSnap(clickSnap) ? clickSnap.point : point;
      if (!lineDraft) {
        setLineDraft(targetPoint);
        setCursor(targetPoint);
        setSnapPreview(isEndpointSnap(clickSnap) ? clickSnap : null);
        return;
      }
      const item = createOrthogonalLine(lineDraft, targetPoint, elements);
      commitLine(item);
      return;
    }

    addAtPoint(activeTool, point);
    stopEdgePan();
  };

  const handleDrop = (event) => {
    event.preventDefault();
    const type = event.dataTransfer.getData("application/x-equipment");
    if (!type) return;
    const point = screenToSvg(event);
    addAtPoint(type, point);
    stopEdgePan();
  };

  const handleDragOver = (event) => {
    event.preventDefault();
    const point = screenToSvg(event);
    const snap = nearestSnap(point);
    setCursor(point);
    setSnapPreview(snap);
    updateEdgePanFromEvent(event, true);
  };

  const handleCanvasPointerDown = (event) => {
    if (activeTool !== "move") return;
    if (selectElementNearEvent(event)) return;
    event.preventDefault();
    stopEdgePan();
    svgRef.current?.setPointerCapture?.(event.pointerId);
    setSelectedId(null);
    setSnapPreview(null);
    setLineDraft(null);
    setPanDrag({
      startClient: { x: event.clientX, y: event.clientY },
      startPan: pan,
      startViewBox: viewBox,
    });
  };

  const handleWheel = (event) => {
    event.preventDefault();
    const direction = event.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP;
    setZoomAround(zoom + direction, event);
  };

  const handlePointerMove = (event) => {
    const point = screenToSvg(event);
    setCursor(point);
    updateEdgePanFromEvent(event, !panDrag && (Boolean(drag) || activeTool !== "select"));

    if (panDrag) {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect) return;
      const dx = ((event.clientX - panDrag.startClient.x) / rect.width) * panDrag.startViewBox.width;
      const dy = ((event.clientY - panDrag.startClient.y) / rect.height) * panDrag.startViewBox.height;
      setPan(clampPanForZoom({ x: panDrag.startPan.x - dx, y: panDrag.startPan.y - dy }, zoom));
      setSkipCanvasClick(true);
      return;
    }

    if (drag) {
      if (drag.kind === "line") {
        let delta = { x: point.x - drag.start.x, y: point.y - drag.start.y };
        const rawLine = {
          ...drag.line,
          x1: drag.line.x1 + delta.x,
          y1: drag.line.y1 + delta.y,
          x2: drag.line.x2 + delta.x,
          y2: drag.line.y2 + delta.y,
        };
        const snap = nearestLineEndpointSnap(rawLine);
        if (snap) {
          delta = { x: delta.x + snap.adjust.x, y: delta.y + snap.adjust.y };
        }
        setSnapPreview(snap);
        if (Math.hypot(delta.x, delta.y) > 0.5) recordDragUndoSnapshot(drag.id);

        setElements(
          drag.originalElements.map((element) => {
            if (element.id === drag.id) {
              return {
                ...element,
                x1: element.x1 + delta.x,
                y1: element.y1 + delta.y,
                x2: element.x2 + delta.x,
                y2: element.y2 + delta.y,
              };
            }
            if (element.attach?.lineId === drag.id) {
              const attach = { ...element.attach, x: element.attach.x + delta.x, y: element.attach.y + delta.y };
              if (element.type !== "line") {
                return {
                  ...element,
                  x: element.x + delta.x,
                  y: element.y + delta.y,
                  attach,
                };
              }
              return { ...element, attach };
            }
            return element;
          }),
        );
        return;
      }

      const nextPoint = { x: point.x - drag.offset.x, y: point.y - drag.offset.y };
      const item = elements.find((element) => element.id === drag.id);
      const snap = nearestDeviceLineEndpointSnap(item, nextPoint) ?? nearestSnap(nextPoint, drag.id);
      const config = item ? paletteFor(item.type) : null;
      setSnapPreview(snap && config?.attach !== "line" ? snap : null);
      if (item && (Math.hypot(nextPoint.x - item.x, nextPoint.y - item.y) > 0.5 || snap)) {
        recordDragUndoSnapshot(drag.id);
      }

      setElements((current) =>
        current.map((element) => {
          if (element.id !== drag.id || element.type === "line") return element;
          if (snap) {
            const snapped = applySnapForType(element.type, nextPoint, snap, element.rotation ?? 0);
            return {
              ...element,
              x: snapped.x,
              y: snapped.y,
              rotation: snapped.rotation ?? autoRotationForSnap(element.type, snap, element.rotation ?? 0),
              attach: snapped.attach,
            };
          }
          return { ...element, x: nextPoint.x, y: nextPoint.y, attach: undefined };
        }),
      );
      return;
    }

    if (activeTool === "line") {
      const snap = nearestLineEndpointAtPoint(point) ?? nearestSnap(point);
      setSnapPreview(isEndpointSnap(snap) ? snap : null);
    } else if (activeTool !== "select" && activeTool !== "move" && activeTool !== "line") {
      setSnapPreview(nearestSnap(point));
    } else {
      setSnapPreview(null);
    }
  };

  const handlePointerUp = () => {
    stopEdgePan();
    if (panDrag) {
      setPanDrag(null);
      return;
    }
    if (!drag) return;
    if (drag.kind === "line") {
      setDrag(null);
      dragHistoryRef.current = null;
      setSnapPreview(null);
      return;
    }
    const item = elements.find((element) => element.id === drag.id);
    if (item && snapPreview) {
      const snapped = applySnapForType(item.type, { x: item.x, y: item.y }, snapPreview, item.rotation ?? 0);
      updateElement(item.id, {
        x: snapped.x,
        y: snapped.y,
        rotation: snapped.rotation ?? autoRotationForSnap(item.type, snapPreview, item.rotation ?? 0),
        attach: snapped.attach,
      }, { history: false });
    }
    setDrag(null);
    dragHistoryRef.current = null;
    setSnapPreview(null);
  };

  const handleElementClick = (event, item) => {
    event.stopPropagation();
    if (activeTool === "line") return;
    setSelectedId(item.id);
    setSnapPreview(null);
  };

  const handleBranchPointerDown = (event, item) => {
    event.stopPropagation();
    setSelectedId(item.id);
    setSnapPreview(null);
  };

  const handleDevicePointerDown = (event, item) => {
    event.stopPropagation();
    svgRef.current?.setPointerCapture?.(event.pointerId);
    setSelectedId(item.id);
    if (activeTool === "line") {
      const clickPoint = screenToSvg(event);
      const terminals = terminalPoints(item);
      const nearestTerminal = terminals
        .map((terminal) => ({
          terminal,
          distance: Math.hypot(clickPoint.x - terminal.x, clickPoint.y - terminal.y),
        }))
        .sort((left, right) => left.distance - right.distance)[0]?.terminal;
      const point = nearestTerminal ? { x: nearestTerminal.x, y: nearestTerminal.y } : { x: item.x, y: item.y };
      if (!lineDraft) {
        setLineDraft(point);
        setCursor(point);
        return;
      }
      const line = createOrthogonalLine(lineDraft, point, elements);
      commitLine(line);
      return;
    }
    if (item.type === "line") return;
    const point = screenToSvg(event);
    dragHistoryRef.current = null;
    setDrag({
      id: item.id,
      offset: { x: point.x - item.x, y: point.y - item.y },
    });
  };

  const handleTerminalPointerDown = (event, owner, terminal) => {
    event.stopPropagation();
    svgRef.current?.setPointerCapture?.(event.pointerId);
    setSelectedId(owner.id);
    if (activeTool !== "line") return;

    const point = { x: terminal.x, y: terminal.y };
    if (!lineDraft) {
      setLineDraft(point);
      setCursor(point);
      setSnapPreview({
        kind: "terminal",
        point,
        owner,
        terminal,
        distance: 0,
      });
      return;
    }

    const line = createOrthogonalLine(lineDraft, point, elements);
    commitLine(line);
  };

  const handleLineEndpointPointerDown = (event, line, endpoint) => {
    event.stopPropagation();
    svgRef.current?.setPointerCapture?.(event.pointerId);
    setSelectedId(line.id);
    if (activeTool !== "line") return;

    const point = { x: endpoint.x, y: endpoint.y };
    const endpointSnap = {
      kind: "lineEndpoint",
      point,
      targetLine: line,
      targetEndpoint: endpoint,
      distance: 0,
      label: `${line.name} ${endpoint.label}`,
    };

    if (!lineDraft) {
      setLineDraft(point);
      setCursor(point);
      setSnapPreview(endpointSnap);
      return;
    }

    const newLine = createOrthogonalLine(lineDraft, point, elements);
    commitLine(newLine);
  };

  const handleLinePointerDown = (event, line) => {
    event.stopPropagation();
    svgRef.current?.setPointerCapture?.(event.pointerId);
    setSelectedId(line.id);
    if (activeTool === "line") {
      const point = screenToSvg(event);
      const nearestEndpoint = lineEndpointPoints(line)
        .map((endpoint) => ({
          endpoint,
          distance: Math.hypot(point.x - endpoint.x, point.y - endpoint.y),
        }))
        .sort((left, right) => left.distance - right.distance)[0];

      if (!nearestEndpoint || nearestEndpoint.distance > 34) return;
      const endpoint = nearestEndpoint.endpoint;
      const endpointPoint = { x: endpoint.x, y: endpoint.y };
      const endpointSnap = {
        kind: "lineEndpoint",
        point: endpointPoint,
        targetLine: line,
        targetEndpoint: endpoint,
        distance: nearestEndpoint.distance,
        label: `${line.name} ${endpoint.label}`,
      };

      if (!lineDraft) {
        setLineDraft(endpointPoint);
        setCursor(endpointPoint);
        setSnapPreview(endpointSnap);
        return;
      }

      const newLine = createOrthogonalLine(lineDraft, endpointPoint, elements);
      commitLine(newLine);
      return;
    }
    const point = screenToSvg(event);
    dragHistoryRef.current = null;
    setDrag({
      kind: "line",
      id: line.id,
      start: point,
      line,
      originalElements: elements,
    });
  };

  const resetDemo = () => {
    stopEdgePan();
    if (projectName || currentProjectId || elements.length > 0) pushUndoSnapshot();
    setElements(initialElements);
    setProjectName("");
    setCurrentProjectId("");
    setSelectedId(null);
    setActiveTool("select");
    setLineDraft(null);
    setHoveredId(null);
    setSnapPreview(null);
    resetView();
    setSaveMessage("已重置为空白");
  };

  const saveProject = () => {
    if (!projectName.trim()) {
      setSaveMessage("请先新建项目");
      return;
    }
    const savedAt = new Date().toISOString();
    const projectId = currentProjectId || `project-${Date.now()}`;
    const record = {
      id: projectId,
      name: projectName,
      savedAt,
      elements,
    };
    const storageKey = "distribution-line-model-projects";
    const saved = JSON.parse(window.localStorage.getItem(storageKey) || "[]");
    const nextSaved = [record, ...saved.filter((item) => item.id !== projectId)];
    window.localStorage.setItem(storageKey, JSON.stringify(nextSaved));
    setCurrentProjectId(projectId);
    setSaveMessage(`已保存 ${new Date(savedAt).toLocaleTimeString("zh-CN", { hour12: false })}`);
  };

  const downloadBlob = (blob, filename) => {
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(href);
  };

  const currentSvgMarkup = () => {
    if (!svgRef.current) return "";
    const clone = svgRef.current.cloneNode(true);
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("width", String(CANVAS.width));
    clone.setAttribute("height", String(CANVAS.height));
    clone.setAttribute("viewBox", `0 0 ${CANVAS.width} ${CANVAS.height}`);
    clone.setAttribute("preserveAspectRatio", "none");
    clone
      .querySelectorAll(
        ".hit-area, .line-hit-area, .endpoint-hit, .terminal-handle, .line-endpoint-handle, .snap-preview, .draft-line",
      )
      .forEach((node) => node.remove());

    const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = Array.from(document.styleSheets)
      .map((sheet) => {
        try {
          return Array.from(sheet.cssRules)
            .map((rule) => rule.cssText)
            .join("\n");
        } catch {
          return "";
        }
      })
      .join("\n");
    clone.insertBefore(style, clone.firstChild);

    return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
  };

  const safeFileName = (suffix) => `${projectName.replace(/[\\/:*?"<>|]+/g, "_") || "配电线路模型图"}.${suffix}`;

  const exportSvg = () => {
    const markup = currentSvgMarkup();
    if (!markup) return;
    downloadBlob(new Blob([markup], { type: "image/svg+xml;charset=utf-8" }), safeFileName("svg"));
    setExportMenuOpen(false);
  };

  const exportPng = () => {
    const markup = currentSvgMarkup();
    if (!markup) return;
    const svgBlob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" });
    const href = URL.createObjectURL(svgBlob);
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = CANVAS.width;
      canvas.height = CANVAS.height;
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0);
      URL.revokeObjectURL(href);
      canvas.toBlob((blob) => {
        if (blob) downloadBlob(blob, safeFileName("png"));
      }, "image/png");
    };
    image.src = href;
    setExportMenuOpen(false);
  };

  const draftTarget = isEndpointSnap(snapPreview) ? snapPreview.point : cursor;
  const draftEnd = lineDraft ? orthogonalEnd(lineDraft, draftTarget) : null;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-mark">
          <div className="brand-icon">电</div>
          <div>
            <h1>快速建模工作台</h1>
            <span>配电线路模型图编辑器</span>
          </div>
        </div>

        <nav className="equipment-ribbon" aria-label="元件库">
          {PALETTE.map((item) => (
            <button
              type="button"
              key={item.type}
              className={`equipment-button ${activeTool === item.type ? "active" : ""}`}
              draggable
              onClick={() => selectTool(item.type)}
              onDragStart={(event) => {
                event.dataTransfer.setData("application/x-equipment", item.type);
                event.dataTransfer.effectAllowed = "copy";
              }}
            >
              <SymbolPreview type={item.type} />
              <strong>{item.label}</strong>
              <span>{item.hint}</span>
            </button>
          ))}
        </nav>

        <div className="tool-strip" aria-label="画布工具">
          {[
            ["select", "选择"],
            ["move", "移动"],
          ].map(([type, label]) => (
            <button
              type="button"
              key={type}
              className={activeTool === type ? "active" : ""}
              onClick={() => selectTool(type)}
            >
              {label}
            </button>
          ))}
          <button type="button" onClick={() => setShowGrid((value) => !value)} className={showGrid ? "active" : ""}>
            网格
          </button>
          <button
            type="button"
            onClick={() => setSnapEnabled((value) => !value)}
            className={snapEnabled ? "active" : ""}
          >
            吸附
          </button>
          <button type="button" onClick={() => zoomBy(-ZOOM_STEP)} disabled={zoom <= MIN_ZOOM} title="缩小画布">
            －
          </button>
          <select value={zoom} onChange={(event) => setZoomAround(Number(event.target.value))} aria-label="缩放">
            <option value={50}>50%</option>
            <option value={75}>75%</option>
            <option value={100}>100%</option>
            <option value={125}>125%</option>
            <option value={150}>150%</option>
            <option value={200}>200%</option>
            <option value={250}>250%</option>
          </select>
          <button type="button" onClick={() => zoomBy(ZOOM_STEP)} disabled={zoom >= MAX_ZOOM} title="放大画布">
            ＋
          </button>
          <button type="button" onClick={resetView}>
            复位
          </button>
          <button type="button" className="danger-tool" onClick={deleteSelected} disabled={!selected} title="删除选中图形">
            删除
          </button>
          <button type="button" className="danger-tool" onClick={clearAll} disabled={elements.length === 0} title="一键清空所有图形">
            清空
          </button>
          <button type="button" onClick={resetDemo}>
            重置
          </button>
          <button type="button" className="save-tool" onClick={saveProject}>
            保存
          </button>
          <div className="export-menu-wrap">
            <button type="button" className="export" onClick={() => setExportMenuOpen((value) => !value)}>
              导出
            </button>
            {exportMenuOpen && (
              <div className="export-menu">
                <button type="button" onClick={exportSvg}>
                  导出为 SVG
                </button>
                <button type="button" onClick={exportPng}>
                  导出为 PNG
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <section className="workspace">
        <aside className="project-panel">
          <div className="panel-section project-section">
            <div className="section-heading">
              <strong>项目 / 线路</strong>
              <div className="tree-actions">
                {hasTreeItems && (
                  <button
                    type="button"
                    className="tree-action"
                    onClick={() => setElementListHidden((value) => !value)}
                    title={elementListHidden ? "展开元素列表" : "隐藏元素列表"}
                  >
                    {elementListHidden ? "展开" : "隐藏"}
                  </button>
                )}
                <button type="button" className="new-project-action" onClick={createProject} title="新建项目">
                  ＋
                </button>
              </div>
            </div>
            <label className="search-box">
              <span>⌕</span>
              <input placeholder="搜索节点" />
            </label>
            {!elementListHidden && hasTreeItems && (
              <div className="tree-tools">
                <button type="button" onClick={() => setTreeGroupsCollapsed(!allTreeGroupsCollapsed)}>
                  {allTreeGroupsCollapsed ? "全部展开" : "分类收起"}
                </button>
              </div>
            )}
            <div className={`tree ${elementListHidden ? "is-collapsed" : ""}`}>
              {!projectName ? (
                <div className="tree-row muted-row">尚未新建项目，请点击“＋”开始</div>
              ) : (
                <div className="tree-row open">
                  <span className="tree-name">▾ {projectName}</span>
                </div>
              )}
              {elementListHidden ? (
                <div className="tree-row tree-summary">
                  <span className="tree-name">
                    元素列表已隐藏（线路 {lines.length}，设备 {devices.length}）
                  </span>
                </div>
              ) : (
                <>
                  {!hasTreeItems && (
                    <div className="tree-row indent muted-row">空白画布，请选择“线路”开始绘制</div>
                  )}
                  {lines.length > 0 && (
                    <div className="tree-group">
                      <button
                        type="button"
                        className="tree-row tree-button tree-category"
                        aria-expanded={!collapsedTreeGroups.lines}
                        onClick={() => toggleTreeGroup("lines")}
                      >
                        <span className="tree-name">{collapsedTreeGroups.lines ? "▸" : "▾"} 线路</span>
                        <em>{lines.length}</em>
                      </button>
                      {!collapsedTreeGroups.lines &&
                        lines.map((line) => (
                          <button
                            type="button"
                            key={line.id}
                            className={`tree-row indent tree-button ${selectedId === line.id ? "active" : ""}`}
                            onClick={() => setSelectedId(line.id)}
                          >
                            <span className="tree-name">{line.name}</span>
                            <em>{line.remark || "馈线"}</em>
                          </button>
                        ))}
                    </div>
                  )}
                  {deviceTreeGroups.map((group) => (
                    <div className="tree-group" key={group.id}>
                      <button
                        type="button"
                        className="tree-row tree-button tree-category"
                        aria-expanded={!collapsedTreeGroups[group.id]}
                        onClick={() => toggleTreeGroup(group.id)}
                      >
                        <span className="tree-name">{collapsedTreeGroups[group.id] ? "▸" : "▾"} {group.label}</span>
                        <em>{group.items.length}</em>
                      </button>
                      {!collapsedTreeGroups[group.id] &&
                        group.items.map((item) => (
                          <button
                            type="button"
                            key={item.id}
                            className={`tree-row indent tree-button ${selectedId === item.id ? "active" : ""}`}
                            onClick={() => setSelectedId(item.id)}
                          >
                            <span className="tree-name">{item.name}</span>
                            <em>{item.attach?.label || "未挂接"}</em>
                          </button>
                        ))}
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>

          <div className="panel-section layer-section">
            <div className="section-heading">
              <strong>图层管理</strong>
            </div>
            {LAYER_OPTIONS.map((layer) => (
              <label className={`layer-row ${visibleLayers[layer.id] ? "active" : ""}`} key={layer.id}>
                <input
                  type="checkbox"
                  checked={visibleLayers[layer.id]}
                  onChange={() => toggleLayerVisibility(layer.id)}
                />
                <span>{layer.label}</span>
                <b>●</b>
                <em>{visibleLayers[layer.id] ? "显示" : "隐藏"}</em>
              </label>
            ))}
          </div>
        </aside>

        <section className="canvas-area">
          <div className="canvas-rulers">
            {Array.from({ length: 12 }, (_, index) => (
              <span key={index}>{index * 20}</span>
            ))}
          </div>
          <svg
            ref={svgRef}
            className={`model-canvas ${activeTool === "move" ? "is-move-tool" : ""} ${panDrag ? "is-panning" : ""}`}
            viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`}
            preserveAspectRatio="none"
            role="img"
            aria-label="配电线路模型图画布"
            onPointerDown={handleCanvasPointerDown}
            onClick={handleCanvasClick}
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
            onMouseLeave={handlePointerUp}
            onWheel={handleWheel}
          >
            <defs>
              <pattern id="small-grid" width="12" height="12" patternUnits="userSpaceOnUse">
                <path d="M 12 0 L 0 0 0 12" fill="none" />
              </pattern>
              <pattern id="big-grid" width="60" height="60" patternUnits="userSpaceOnUse">
                <rect width="60" height="60" fill={showGrid ? "url(#small-grid)" : "transparent"} />
                <path d="M 60 0 L 0 0 0 60" fill="none" />
              </pattern>
            </defs>
            <rect
              x={BACKGROUND_BOUNDS.x}
              y={BACKGROUND_BOUNDS.y}
              width={BACKGROUND_BOUNDS.width}
              height={BACKGROUND_BOUNDS.height}
              className="canvas-bg"
            />
            <rect
              x={BACKGROUND_BOUNDS.x}
              y={BACKGROUND_BOUNDS.y}
              width={BACKGROUND_BOUNDS.width}
              height={BACKGROUND_BOUNDS.height}
              className={showGrid ? "grid-bg" : "grid-bg hidden"}
            />
            <rect width={CANVAS.width} height={CANVAS.height} className="canvas-frame" />

            {visibleLayers.lines &&
              lines.map((line) => (
                <g
                  className={`line-layer ${selectedId === line.id ? "is-selected" : ""}`}
                  key={line.id}
                  onPointerDown={(event) => handleLinePointerDown(event, line)}
                  onPointerEnter={() => setHoveredId(line.id)}
                  onPointerLeave={() => setHoveredId((current) => (current === line.id ? null : current))}
                  onClick={(event) => handleElementClick(event, line)}
                >
                  <polygon className="line-hit-area" points={lineHitPolygon(line)} />
                  <line
                    className="line-visible"
                    x1={line.x1}
                    y1={line.y1}
                    x2={line.x2}
                    y2={line.y2}
                  />
                  <circle cx={line.x1} cy={line.y1} r="5" />
                  <circle cx={line.x2} cy={line.y2} r="5" />
                </g>
              ))}

            {visibleLayers.labels && visibleLayers.lines && (
              <g className="line-label-layer">
                {lineLabels.map((label) => (
                  <g
                    className={`line-label ${label.selected ? "is-selected" : ""} ${label.hovered ? "is-hovered" : ""}`}
                    key={`${label.id}-label`}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      setSelectedId(label.id);
                    }}
                    onClick={(event) => {
                      const line = lines.find((item) => item.id === label.id);
                      if (line) handleElementClick(event, line);
                    }}
                  >
                    <rect x={label.boxX} y={label.boxY} width={label.width} height={label.height} rx="5" />
                    <text x={label.textX} y={label.textY} textAnchor="middle">
                      {label.text}
                    </text>
                  </g>
                ))}
              </g>
            )}

            {visibleLayers.lines &&
              visibleLayers.devices &&
              elements
                .filter((item) => item.type !== "line" && item.attach?.mode === "branch")
              .map((item) => (
                <g
                  key={`${item.id}-branch`}
                  className={`branch-line ${selectedId === item.id ? "is-selected" : ""}`}
                  onPointerDown={(event) => handleBranchPointerDown(event, item)}
                  onClick={(event) => handleElementClick(event, item)}
                >
                  <path d={branchPathForItem(item)} />
                  <circle cx={item.attach.x} cy={item.attach.y} r="9" />
                </g>
              ))}

            {visibleLayers.lines && lineDraft && (
              <g className="draft-line">
                <line x1={lineDraft.x} y1={lineDraft.y} x2={draftEnd.x} y2={draftEnd.y} />
                <circle cx={lineDraft.x} cy={lineDraft.y} r="5" />
                <circle cx={draftEnd.x} cy={draftEnd.y} r="5" />
                <text x={(lineDraft.x + draftEnd.x) / 2} y={(lineDraft.y + draftEnd.y) / 2 - 12} textAnchor="middle">
                  正交线路预览
                </text>
              </g>
            )}

            {visibleLayers.devices &&
              elements
                .filter((item) => item.type !== "line")
              .map((item) => (
                <g
                  key={item.id}
                  className="device-hitbox"
                  onPointerDown={(event) => handleDevicePointerDown(event, item)}
                  onClick={(event) => handleElementClick(event, item)}
                >
                  <DeviceGlyph
                    item={item}
                    selected={selectedId === item.id}
                    labelPlacement={towerLabelById.get(item.id)}
                    showLabels={visibleLayers.labels}
                  />
                  <DeviceTerminalDots item={item} />
                </g>
              ))}

            {visibleLayers.lines &&
              activeTool === "line" &&
              lines.flatMap((line) =>
                lineEndpointPoints(line).map((endpoint) => {
                  const isActive =
                    snapPreview?.kind === "lineEndpoint" &&
                    snapPreview.targetLine?.id === line.id &&
                    snapPreview.targetEndpoint?.id === endpoint.id;
                  return (
                    <g
                      key={`${line.id}-${endpoint.id}-line-endpoint`}
                      className={`line-endpoint-handle ${isActive ? "active" : ""}`}
                      onPointerDown={(event) => handleLineEndpointPointerDown(event, line, endpoint)}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <circle className="endpoint-hit" cx={endpoint.x} cy={endpoint.y} r="22" />
                      <circle className="endpoint-ring" cx={endpoint.x} cy={endpoint.y} r="11" />
                      <circle className="endpoint-core" cx={endpoint.x} cy={endpoint.y} r="4" />
                    </g>
                  );
                }),
              )}

            {visibleLayers.devices &&
              activeTool === "line" &&
              devices.flatMap((item) =>
                terminalPoints(item).map((terminal) => (
                  <g
                    key={`${item.id}-${terminal.id}-terminal`}
                    className="terminal-handle"
                    onPointerDown={(event) => handleTerminalPointerDown(event, item, terminal)}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <circle cx={terminal.x} cy={terminal.y} r="9" />
                    <circle cx={terminal.x} cy={terminal.y} r="3" />
                  </g>
                )),
              )}

            {snapPreview && (
              <g className="snap-preview">
                <circle cx={snapPreview.point.x} cy={snapPreview.point.y} r="18" />
                <circle cx={snapPreview.point.x} cy={snapPreview.point.y} r="7" />
                <text x={snapPreview.point.x + 22} y={snapPreview.point.y - 22}>
                  {snapPreview.kind === "terminal" || snapPreview.kind === "lineEndpoint" ? "端点吸附" : "自动挂接"}
                </text>
              </g>
            )}

          </svg>
        </section>

        <Inspector
          selected={selected}
          updateSelected={updateSelected}
          rotateSelected={rotateSelected}
          detachSelected={detachSelected}
        />
      </section>

      <footer className="statusbar">
        <span>就绪</span>
        <span>
          坐标：X {cursor.x.toFixed(0)}，Y {cursor.y.toFixed(0)} m
        </span>
        <span>缩放：{zoom}%</span>
        <span>电压等级：{selected?.voltage ?? "10kV"}</span>
        <span>总线路长度：{totalLength} m</span>
        <span>项目：{projectName || "未新建项目"}</span>
        <span className="autosave">● {saveMessage}</span>
      </footer>

      {projectDialogOpen && (
        <div className="modal-backdrop" role="presentation">
          <form
            className="project-dialog"
            onSubmit={(event) => {
              event.preventDefault();
              confirmCreateProject();
            }}
          >
            <header>
              <strong>新建项目</strong>
              <button type="button" onClick={() => setProjectDialogOpen(false)}>
                ×
              </button>
            </header>
            <label>
              <span>线路名称</span>
              <input
                autoFocus
                value={draftProjectName}
                placeholder="例如：城南10kV线路"
                onChange={(event) => setDraftProjectName(event.target.value)}
              />
            </label>
            <p>点击确定后将进入新的空白画布，绘制完成后可点击“保存”。</p>
            <div className="dialog-actions">
              <button type="button" onClick={() => setProjectDialogOpen(false)}>
                取消
              </button>
              <button type="submit" className="primary" disabled={!draftProjectName.trim()}>
                确定
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
